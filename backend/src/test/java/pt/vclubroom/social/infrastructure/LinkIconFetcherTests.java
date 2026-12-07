package pt.vclubroom.social.infrastructure;

import static org.assertj.core.api.Assertions.assertThat;

import java.awt.Color;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.net.InetAddress;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;

/** Link icons (E42-S04): which addresses may be fetched, which page links are icons, and decoding to 32 and 64 px. */
class LinkIconFetcherTests {

    @Test
    void onlyPublicAddressesAndRealHostNames() throws Exception {
        for (String blocked : new String[] {"127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1",
            "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "2001:db8::1"}) {
            assertThat(LinkIconFetcher.isPublic(InetAddress.getByName(blocked))).as(blocked).isFalse();
        }
        assertThat(LinkIconFetcher.isPublic(InetAddress.getByName("140.82.112.3"))).isTrue();
        assertThat(LinkIconFetcher.isPublic(InetAddress.getByName("2a01:4f8::1"))).isTrue();
        assertThat(LinkIconFetcher.validHost("github.com")).isTrue();
        assertThat(LinkIconFetcher.validHost("127.0.0.1")).isFalse();
        assertThat(LinkIconFetcher.validHost("localhost")).isFalse();
        assertThat(LinkIconFetcher.validHost("[::1]")).isFalse();
    }

    @Test
    void pageIconsBestFirstWithoutSvg() {
        String html = """
            <head><link rel="stylesheet" href="/a.css"><link rel="icon" type="image/svg+xml" href="/i.svg">
            <link rel="shortcut icon" href="/favicon-16.png" sizes="16x16"><link rel='icon' href='/i-48.png' sizes='48x48'>
            <link href="https://cdn.example.org/touch.png" rel="apple-touch-icon"></head>""";
        assertThat(LinkIconFetcher.iconLinks(html, URI.create("https://example.org/home/"))).containsExactly(
            URI.create("https://cdn.example.org/touch.png"), URI.create("https://example.org/i-48.png"), URI.create("https://example.org/favicon-16.png"));
    }

    @Test
    void pngAndIcoBecome32And64PixelPngs() throws Exception {
        BufferedImage red = new BufferedImage(48, 48, BufferedImage.TYPE_INT_ARGB);
        var g = red.createGraphics();
        g.setColor(Color.RED);
        g.fillRect(0, 0, 48, 48);
        g.dispose();
        byte[] png = IconImages.png(red);

        var fromPng = IconImages.normalise(png).orElseThrow();
        assertThat(ImageIO.read(new ByteArrayInputStream(fromPng.png32())).getWidth()).isEqualTo(32);
        assertThat(ImageIO.read(new ByteArrayInputStream(fromPng.png64())).getWidth()).isEqualTo(64);

        assertThat(IconImages.normalise(ico(png))).isPresent();                                 // ICO with a PNG inside
        BufferedImage fromBitmap = ImageIO.read(new ByteArrayInputStream(IconImages.normalise(ico(dib32(16))).orElseThrow().png32()));
        assertThat(new Color(fromBitmap.getRGB(16, 16), true)).isEqualTo(new Color(0, 0, 255, 255));   // 32-bit bitmap, blue

        assertThat(IconImages.normalise("not an image".getBytes())).isEmpty();
        BufferedImage huge = new BufferedImage(2000, 10, BufferedImage.TYPE_INT_ARGB);
        assertThat(IconImages.normalise(IconImages.png(huge))).isEmpty();                       // too big a side
    }

    private static byte[] ico(byte[] entry) {
        ByteBuffer b = ByteBuffer.allocate(6 + 16 + entry.length).order(ByteOrder.LITTLE_ENDIAN);
        b.putShort((short) 0).putShort((short) 1).putShort((short) 1);
        b.put((byte) 16).put((byte) 16).put((byte) 0).put((byte) 0).putShort((short) 1).putShort((short) 32).putInt(entry.length).putInt(22);
        b.put(entry);
        return b.array();
    }

    private static byte[] dib32(int side) {
        ByteBuffer b = ByteBuffer.allocate(40 + side * side * 4 + side * 4).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(40).putInt(side).putInt(side * 2).putShort((short) 1).putShort((short) 32).putInt(0).putInt(0).putInt(0).putInt(0).putInt(0).putInt(0);
        for (int i = 0; i < side * side; i++) {
            b.put((byte) 255).put((byte) 0).put((byte) 0).put((byte) 255);                      // B G R A
        }
        return b.array();
    }
}
