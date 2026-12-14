package pt.vclubroom.shared.web;

import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.UnknownHostException;

/**
 * #1546: the address a limit is keyed on. IPv4 as it is; IPv6 by its /64, the block one subscriber gets, so a single
 * client can't step around a per-address limit by changing the last 64 bits.
 */
public final class ClientAddress {

    private ClientAddress() {
    }

    public static String key(String remote) {
        if (remote == null || !remote.contains(":")) {
            return remote;
        }
        try {
            InetAddress parsed = InetAddress.getByName(remote.startsWith("[") ? remote.substring(1, remote.length() - 1) : remote);
            if (!(parsed instanceof Inet6Address)) {
                return parsed.getHostAddress();
            }
            byte[] a = parsed.getAddress();
            return String.format("%x:%x:%x:%x::/64", (a[0] & 0xff) << 8 | a[1] & 0xff, (a[2] & 0xff) << 8 | a[3] & 0xff,
                (a[4] & 0xff) << 8 | a[5] & 0xff, (a[6] & 0xff) << 8 | a[7] & 0xff);
        } catch (UnknownHostException e) {
            return remote;                                              // not an address: keyed as given
        }
    }
}
