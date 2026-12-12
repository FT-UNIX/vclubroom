package pt.vclubroom.realtime.infrastructure;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Lazy;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.MessageHandler;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.messaging.simp.broker.SimpleBrokerMessageHandler;
import org.springframework.messaging.simp.stomp.StompCommand;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.messaging.simp.user.UserDestinationMessageHandler;
import org.springframework.messaging.support.ExecutorChannelInterceptor;
import org.springframework.messaging.support.MessageBuilder;
import org.springframework.stereotype.Component;

/**
 * Answers a SUBSCRIBE that asks for a receipt with RECEIPT once the broker has registered it (#766): from then on,
 * every push to that destination reaches the client. A client that resyncs over HTTP after the RECEIPT misses nothing.
 * Spring's simple broker sends none by itself.
 *
 * <p>The client inbound channel hands each message to each of its handlers in turn, and this runs after one of them
 * has handled it: the simple broker for /topic and /queue, the user destination handler for /user/… (which passes the
 * translated SUBSCRIBE to the broker in the same call). A refused SUBSCRIBE (SubscriptionAuthorizationInterceptor)
 * never reaches a handler: it gets ERROR, not RECEIPT.
 */
@Component
class SubscriptionReceiptInterceptor implements ExecutorChannelInterceptor {

    private static final byte[] EMPTY = new byte[0];

    private final MessageChannel clientOutboundChannel;
    private final String userPrefix;

    SubscriptionReceiptInterceptor(@Lazy @Qualifier("clientOutboundChannel") MessageChannel clientOutboundChannel) {
        this.clientOutboundChannel = clientOutboundChannel;                // lazy: the broker config builds this channel
        this.userPrefix = "/user/";                                         // MessageBrokerRegistry.setUserDestinationPrefix
    }

    @Override
    public void afterMessageHandled(Message<?> message, MessageChannel channel, MessageHandler handler, Exception ex) {
        if (ex != null || SimpMessageHeaderAccessor.getMessageType(message.getHeaders()) != SimpMessageType.SUBSCRIBE) {
            return;
        }
        StompHeaderAccessor subscribe = StompHeaderAccessor.wrap(message);
        String receipt = subscribe.getReceipt();
        String destination = subscribe.getDestination();
        if (receipt == null || destination == null) {
            return;
        }
        boolean registered = destination.startsWith(userPrefix)
            ? handler instanceof UserDestinationMessageHandler
            : handler instanceof SimpleBrokerMessageHandler;
        if (!registered) {
            return;                                                         // another handler: not the one that registers it
        }
        StompHeaderAccessor answer = StompHeaderAccessor.create(StompCommand.RECEIPT);
        answer.setReceiptId(receipt);
        answer.setSessionId(subscribe.getSessionId());
        clientOutboundChannel.send(MessageBuilder.createMessage(EMPTY, answer.getMessageHeaders()));
    }
}
