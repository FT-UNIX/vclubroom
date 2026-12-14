package pt.vclubroom.identity.application;

import java.util.List;

/**
 * What the consent page shows (E20-S05): the app, who made it, the scopes it asks for and those already granted.
 * verified (U-23): admins checked the app (formerly "trusted"; the platform's own clients too). fortyTwoLogin: mine,
 * shown inline where an app asks for it, so I see exactly what I share. ownerHandle (DV-37, #1026): the maker's
 * Clubroom name, which a free-text name can't fake (null for Clubroom's own apps). returnHosts (DV-39): the hosts of
 * the app's registered redirect addresses, where answering sends you.
 */
public record ConsentRequestView(String clientId, String name, String description, String homepageUrl, String ownerName,
                                 String ownerHandle, List<String> scopes, List<String> granted, boolean verified,
                                 String fortyTwoLogin, List<String> returnHosts) {
}
