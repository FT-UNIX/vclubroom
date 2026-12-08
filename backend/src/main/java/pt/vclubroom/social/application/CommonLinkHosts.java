package pt.vclubroom.social.application;

import java.util.List;

/**
 * Sites people often put on their profiles (E42-S04): their icons are fetched ahead, when the app starts, so a link to
 * them shows its icon at once. Kept in the table even while nobody links to them. Other sites are fetched when a link
 * to them is saved. Hosts as typed in links, so both the bare and the www. form where people use both.
 */
final class CommonLinkHosts {

    static final List<String> HOSTS = List.of(
        // code
        "github.com", "www.github.com", "gitlab.com", "bitbucket.org", "codeberg.org", "gitea.com", "sr.ht",
        "stackoverflow.com", "codepen.io", "dev.to", "hashnode.com", "medium.com", "substack.com",
        "npmjs.com", "www.npmjs.com", "pypi.org", "crates.io", "hub.docker.com", "huggingface.co", "kaggle.com", "www.kaggle.com",
        "leetcode.com", "hackerrank.com", "www.hackerrank.com", "codeforces.com", "codewars.com", "www.codewars.com",
        "tryhackme.com", "www.hackthebox.com", "app.hackthebox.com", "root-me.org", "www.root-me.org",
        // 42 and us
        "profile.intra.42.fr", "42.fr", "www.42.fr", "42lisboa.com", "www.42lisboa.com", "42porto.com", "www.42porto.com",
        "ft-unix.club", "clubroom.ft-unix.club",
        // social
        "linkedin.com", "www.linkedin.com", "x.com", "twitter.com", "bsky.app", "mastodon.social", "threads.net", "www.threads.net",
        "instagram.com", "www.instagram.com", "facebook.com", "www.facebook.com", "tiktok.com", "www.tiktok.com",
        "reddit.com", "www.reddit.com", "discord.com", "discord.gg", "t.me", "telegram.me", "linktr.ee", "about.me", "keybase.io",
        // video, music, games, art
        "youtube.com", "www.youtube.com", "youtu.be", "twitch.tv", "www.twitch.tv", "vimeo.com", "spotify.com", "open.spotify.com",
        "soundcloud.com", "bandcamp.com", "itch.io", "steamcommunity.com", "store.steampowered.com", "chess.com", "www.chess.com",
        "lichess.org", "behance.net", "www.behance.net", "dribbble.com", "artstation.com", "www.artstation.com", "figma.com",
        "www.figma.com", "pinterest.com", "www.pinterest.com", "flickr.com", "www.flickr.com", "unsplash.com",
        // support and writing
        "patreon.com", "www.patreon.com", "ko-fi.com", "buymeacoffee.com", "www.buymeacoffee.com", "notion.so", "www.notion.so",
        "orcid.org", "scholar.google.com", "researchgate.net", "www.researchgate.net", "google.com", "www.google.com");

    private CommonLinkHosts() {
    }
}
