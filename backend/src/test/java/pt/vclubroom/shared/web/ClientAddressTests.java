package pt.vclubroom.shared.web;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** #1546: limits count IPv6 clients by their /64, IPv4 ones by address. */
class ClientAddressTests {

    @Test
    void ipv6IsKeyedByItsSlash64() {
        assertThat(ClientAddress.key("2001:db8:aa:bb:1:2:3:4")).isEqualTo("2001:db8:aa:bb::/64");
        assertThat(ClientAddress.key("2001:db8:aa:bb::ffff")).isEqualTo("2001:db8:aa:bb::/64");
        assertThat(ClientAddress.key("[2001:db8::1]")).isEqualTo("2001:db8:0:0::/64");
        assertThat(ClientAddress.key("203.0.113.9")).isEqualTo("203.0.113.9");
        assertThat(ClientAddress.key(null)).isNull();
    }
}
