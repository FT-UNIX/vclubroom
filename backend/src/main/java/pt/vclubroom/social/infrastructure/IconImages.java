package pt.vclubroom.social.infrastructure;

import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Iterator;
import java.util.Optional;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.stream.ImageInputStream;
import pt.vclubroom.social.application.LinkIcons;

/**
 * Turns a fetched icon (PNG, JPEG, GIF, BMP or ICO, the last with PNG or bitmap entries) into 32 and 64 px PNGs
 * (E42-S04). Images over 1024 px a side are refused before decoding, so a small file can't expand into a huge one.
 */
final class IconImages {

    static final int MAX_SIDE = 1024;

    private IconImages() {
    }

    static Optional<LinkIcons.Icon> normalise(byte[] bytes) {
        try {
            BufferedImage image = isIco(bytes) ? fromIco(bytes) : decode(bytes);
            if (image == null || image.getWidth() < 8 || image.getHeight() < 8) {
                return Optional.empty();
            }
            return Optional.of(new LinkIcons.Icon(png(scale(image, 32)), png(scale(image, 64))));
        } catch (IOException | RuntimeException e) {
            return Optional.empty();
        }
    }

    private static boolean isIco(byte[] b) {
        return b.length > 6 && b[0] == 0 && b[1] == 0 && b[2] == 1 && b[3] == 0;
    }

    /** Through ImageIO, checking the size from the header first. */
    static BufferedImage decode(byte[] bytes) throws IOException {
        try (ImageInputStream in = ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
            if (in == null) {
                return null;
            }
            Iterator<ImageReader> readers = ImageIO.getImageReaders(in);
            if (!readers.hasNext()) {
                return null;
            }
            ImageReader reader = readers.next();
            try {
                reader.setInput(in, true, true);
                if (reader.getWidth(0) > MAX_SIDE || reader.getHeight(0) > MAX_SIDE) {
                    return null;
                }
                return reader.read(0);
            } finally {
                reader.dispose();
            }
        }
    }

    /** The biggest entry (up to 256 px): PNG inside, or a bitmap (32-bit with alpha, or older depths through ImageIO). */
    private static BufferedImage fromIco(byte[] bytes) throws IOException {
        ByteBuffer buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        int count = buf.getShort(4) & 0xffff;
        int best = -1;
        int bestSide = -1;
        for (int i = 0; i < count && 6 + 16 * (i + 1) <= bytes.length; i++) {
            int side = bytes[6 + 16 * i] & 0xff;
            side = side == 0 ? 256 : side;
            if (side > bestSide) {
                bestSide = side;
                best = i;
            }
        }
        if (best < 0) {
            return null;
        }
        int size = buf.getInt(6 + 16 * best + 8);
        int offset = buf.getInt(6 + 16 * best + 12);
        if (offset < 0 || size <= 0 || (long) offset + size > bytes.length) {
            return null;
        }
        byte[] entry = java.util.Arrays.copyOfRange(bytes, offset, offset + size);
        if (entry.length > 8 && (entry[0] & 0xff) == 0x89 && entry[1] == 'P' && entry[2] == 'N' && entry[3] == 'G') {
            return decode(entry);
        }
        return fromDib(entry);
    }

    private static BufferedImage fromDib(byte[] dib) throws IOException {
        ByteBuffer d = ByteBuffer.wrap(dib).order(ByteOrder.LITTLE_ENDIAN);
        int headerSize = d.getInt(0);
        int width = d.getInt(4);
        int height = d.getInt(8) / 2;                                    // the XOR image, then the AND mask
        int bits = d.getShort(14);
        if (width <= 0 || height <= 0 || width > 256 || height > 256) {
            return null;
        }
        if (bits == 32) {
            BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_ARGB);
            int row = width * 4;
            if (headerSize + (long) row * height > dib.length) {
                return null;
            }
            boolean anyAlpha = false;
            for (int y = 0; y < height; y++) {
                for (int x = 0; x < width; x++) {
                    anyAlpha |= dib[headerSize + (height - 1 - y) * row + x * 4 + 3] != 0;
                }
            }
            for (int y = 0; y < height; y++) {
                for (int x = 0; x < width; x++) {
                    int p = headerSize + (height - 1 - y) * row + x * 4;
                    int a = anyAlpha ? dib[p + 3] & 0xff : 0xff;
                    image.setRGB(x, y, a << 24 | (dib[p + 2] & 0xff) << 16 | (dib[p + 1] & 0xff) << 8 | (dib[p] & 0xff));
                }
            }
            return image;
        }
        // Older depths: a BMP file with the height halved; ImageIO reads the colours (the AND mask's transparency is lost).
        byte[] patched = dib.clone();
        ByteBuffer.wrap(patched).order(ByteOrder.LITTLE_ENDIAN).putInt(8, height);
        int colours = bits <= 8 ? (d.getInt(32) == 0 ? 1 << bits : d.getInt(32)) : 0;
        ByteBuffer file = ByteBuffer.allocate(14 + patched.length).order(ByteOrder.LITTLE_ENDIAN);
        file.put((byte) 'B').put((byte) 'M').putInt(14 + patched.length).putInt(0).putInt(14 + headerSize + colours * 4).put(patched);
        return decode(file.array());
    }

    /** Down in halves for a clean result, then to the exact size; transparent padding keeps non-square icons centred. */
    static BufferedImage scale(BufferedImage source, int side) {
        BufferedImage current = source;
        while (Math.max(current.getWidth(), current.getHeight()) >= side * 2) {
            current = draw(current, Math.max(1, current.getWidth() / 2), Math.max(1, current.getHeight() / 2), current.getWidth() / 2, current.getHeight() / 2, 0, 0);
        }
        double ratio = (double) side / Math.max(current.getWidth(), current.getHeight());
        int w = Math.max(1, (int) Math.round(current.getWidth() * ratio));
        int h = Math.max(1, (int) Math.round(current.getHeight() * ratio));
        return draw(current, side, side, w, h, (side - w) / 2, (side - h) / 2);
    }

    private static BufferedImage draw(BufferedImage source, int canvasW, int canvasH, int w, int h, int x, int y) {
        BufferedImage out = new BufferedImage(canvasW, canvasH, BufferedImage.TYPE_INT_ARGB);
        var g = out.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
            g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
            g.drawImage(source, x, y, w, h, null);
        } finally {
            g.dispose();
        }
        return out;
    }

    static byte[] png(BufferedImage image) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "png", out);
        return out.toByteArray();
    }
}
