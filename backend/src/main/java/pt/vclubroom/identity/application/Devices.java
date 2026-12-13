package pt.vclubroom.identity.application;

/** #1188 (SD-1): a browser's User-Agent in the words Settings › Security shows ("Chrome on a Mac"). */
final class Devices {

    private Devices() {
    }

    static String describe(Object agent) {
        if (!(agent instanceof String ua) || ua.isBlank()) {
            return "A browser";                                                 // Q396-3: as for one we don't know
        }
        String browser = ua.contains("Edg/") ? "Edge" : ua.contains("OPR/") ? "Opera" : ua.contains("Firefox/") || ua.contains("FxiOS/") ? "Firefox"
            : ua.contains("Chrome/") || ua.contains("CriOS/") ? "Chrome" : ua.contains("Safari/") ? "Safari" : "A browser";
        String device = ua.contains("iPhone") ? "an iPhone" : ua.contains("iPad") ? "an iPad" : ua.contains("Android") ? "an Android phone"
            : ua.contains("Mac OS X") || ua.contains("Macintosh") ? "a Mac" : ua.contains("Windows") ? "Windows"
            : ua.contains("CrOS") ? "a Chromebook" : ua.contains("Linux") ? "Linux" : null;
        return device == null ? browser : browser + " on " + device;
    }
}
