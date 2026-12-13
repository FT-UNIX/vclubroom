/** The open Community tab (E32): topics, Threads-style posts and replies for everyone signed in, outside clubs. */
@ApplicationModule(displayName = "Community", allowedDependencies = {"shared", "identity::api", "identity::events", "media::api", "realtime::api", "realtime::spi", "social::api", "audit::api", "emoji::api"})
package pt.vclubroom.community;
import org.springframework.modulith.ApplicationModule;
