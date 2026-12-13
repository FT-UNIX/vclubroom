package pt.vclubroom.support.infrastructure;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.ConstructorBinding;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * app.support.forgejo.*: where the tracker is, the bot's token, the repository tickets go to, the development
 * repository whose issues tickets can be linked to (E18-S03), as "owner/name", and the team of the repository's
 * organisation whose members answer reporters (#1428).
 */
@ConfigurationProperties("app.support.forgejo")
public record ForgejoProperties(@DefaultValue("http://localhost:3000") String url, String token,
                                @DefaultValue("vclubroom/support") String repository,
                                @DefaultValue("vclubroom/vclubroom") String development,
                                @DefaultValue("staff") String staffTeam) {

    /** Binding takes this one: with a second constructor, Spring needs to be told. */
    @ConstructorBinding
    public ForgejoProperties {
    }

    public ForgejoProperties(String url, String token, String repository, String development) {
        this(url, token, repository, development, "staff");
    }

    /** The organisation the support repository belongs to, whose team staffTeam is. */
    public String organisation() {
        return repository.substring(0, repository.indexOf('/'));
    }
}
