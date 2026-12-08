//! Emoji against a real database (Java's `EmojiIntegrationTests`, and the rules it doesn't reach). Skipped without
//! `TEST_DATABASE_URL`.

use clubs::Actor;
use emoji::http::NewEmoji;
use emoji::{Error, Refusal};
use platform::db::PgPool;
use platform::storage::PublicFiles;
use time::OffsetDateTime;
use uuid::Uuid;

struct World {
    pool: PgPool,
    files: PublicFiles,
    club: Uuid,
    owner: Actor,
    ana: Actor,
    outsider: Actor,
    admin: Actor,
}

async fn world() -> Option<World> {
    let pool = platform::testing::database().await?;
    let person = |h: &'static str, admin: bool| {
        let pool = pool.clone();
        async move { Actor { user: identity::test_person(&pool, h, None).await, admin } }
    };
    let (owner, ana, outsider, admin) = (
        person("olga", false).await,
        person("ana", false).await,
        person("out", false).await,
        person("adm", true).await,
    );
    let club = clubs::testing::club(&pool, owner.user, &[ana.user]).await;
    Some(World { pool, files: PublicFiles::new("https://club.invalid/"), club, owner, ana, outsider, admin })
}

impl World {
    async fn image(&self, who: Actor) -> Uuid {
        media::testing::upload(&self.pool, who.user, "EMOJI").await
    }

    async fn add(
        &self,
        who: Actor,
        club: Option<Uuid>,
        name: &str,
        image: Uuid,
    ) -> Result<emoji::http::EmojiView, Error> {
        let new = NewEmoji { name: Some(name.into()), media_id: Some(image), ..NewEmoji::default() };
        let mut tx = self.pool.begin().await.unwrap();
        let added = emoji::add(&mut tx, &self.files, who, club, Some(new), OffsetDateTime::now_utc()).await;
        if added.is_ok() {
            tx.commit().await.unwrap();
        }
        added
    }

    async fn set(&self, who: Actor, club: Option<Uuid>) -> Result<emoji::http::EmojiSet, Error> {
        emoji::set(&mut self.pool.acquire().await.unwrap(), &self.files, who, club).await
    }

    async fn remove(&self, who: Actor, id: Uuid) -> Result<(), Error> {
        let mut tx = self.pool.begin().await.unwrap();
        let removed = emoji::remove(&mut tx, who, id, OffsetDateTime::now_utc()).await;
        if removed.is_ok() {
            tx.commit().await.unwrap();
        }
        removed
    }

    async fn audit(&self, id: Uuid) -> Vec<(String, Option<String>, serde_json::Value)> {
        sqlx::query_as("SELECT action, target_label, details FROM audit.entries WHERE target_id = $1 ORDER BY at")
            .bind(id.to_string())
            .fetch_all(&self.pool)
            .await
            .unwrap()
    }
}

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn owners_manage_their_club_s_emoji_and_members_see_them() {
    let Some(w) = world().await else { return };
    let image = w.image(w.owner).await;
    let added = w.add(w.owner, Some(w.club), " :Party_Parrot: ", image).await.unwrap();
    assert_eq!(added.name, "party_parrot");
    assert_eq!(added.url, format!("https://club.invalid/media-public/test/{image}.png"));
    assert_eq!(added.added_by.as_ref().map(|p| p.id), Some(w.owner.user));
    let attached: String = sqlx::query_scalar("SELECT status FROM media.media_objects WHERE id = $1")
        .bind(image)
        .fetch_one(&w.pool)
        .await
        .unwrap();
    assert_eq!(attached, "ATTACHED");

    let again = w.image(w.owner).await;
    assert!(
        matches!(w.add(w.owner, Some(w.club), "party_parrot", again).await, Err(Error::NameTaken(n)) if n == "party_parrot")
    );
    assert_eq!(refused(w.add(w.owner, Some(w.club), "a", again).await), Refusal::NameInvalid);
    let anas = w.image(w.ana).await;
    assert_eq!(refused(w.add(w.ana, Some(w.club), "mine", anas).await), Refusal::ManageClub);

    let seen = w.set(w.ana, Some(w.club)).await.unwrap();
    assert_eq!((seen.emoji.len(), seen.can_manage, seen.max), (1, false, 50));
    assert_eq!((seen.emoji[0].added_by.as_ref(), seen.emoji[0].added_at), (None, None), "managers only");
    let managed = w.set(w.owner, Some(w.club)).await.unwrap();
    assert!(managed.can_manage && managed.emoji[0].added_at.is_some());
    assert_eq!(refused(w.set(w.outsider, Some(w.club)).await), Refusal::NotAMember);
    assert_eq!(refused(w.set(w.owner, Some(Uuid::now_v7())).await), Refusal::ClubNotFound);
    assert!(w.set(w.admin, Some(w.club)).await.unwrap().can_manage, "admins see and manage every set");

    assert_eq!(refused(w.remove(w.ana, added.id).await), Refusal::ManageClub);
    w.remove(w.owner, added.id).await.unwrap();
    assert_eq!(w.set(w.owner, Some(w.club)).await.unwrap().emoji, []);
    assert_eq!(refused(w.remove(w.owner, added.id).await), Refusal::NotFound);
    let log = w.audit(added.id).await;
    let actions: Vec<_> = log.iter().map(|(a, l, _)| (a.as_str(), l.as_deref())).collect();
    assert_eq!(actions, [("EMOJI_ADDED", Some(":party_parrot:")), ("EMOJI_REMOVED", Some(":party_parrot:"))]);
    assert_eq!(log[0].2, serde_json::json!({ "clubId": w.club }));
}

#[tokio::test]
async fn the_community_s_set_is_for_admins_and_admins_remove_any_emoji() {
    let Some(w) = world().await else { return };
    let owners = w.image(w.owner).await;
    assert_eq!(refused(w.add(w.owner, None, "nope", owners).await), Refusal::ManageCommunity);
    let name = format!("wave_{}", &Uuid::now_v7().simple().to_string()[20..]);
    let wave = w.add(w.admin, None, &name, w.image(w.admin).await).await.unwrap();
    assert_eq!(wave.club_id, None);
    let community = w.set(w.owner, None).await.unwrap();
    assert!(!community.can_manage && community.emoji.iter().any(|e| e.name == name));
    assert_eq!(w.audit(wave.id).await[0].2, serde_json::json!({ "set": "community" }));

    let rude = w.add(w.owner, Some(w.club), "rude", owners).await.unwrap();
    w.remove(w.admin, rude.id).await.unwrap();
    w.remove(w.admin, wave.id).await.unwrap();
}

#[tokio::test]
async fn images_must_be_the_adder_s_own_emoji_uploads() {
    let Some(w) = world().await else { return };
    let anas = w.image(w.ana).await;
    let attach = |r: Result<emoji::http::EmojiView, Error>| match r {
        Err(Error::MediaNotAttachable(detail)) => detail,
        other => panic!("expected MEDIA_NOT_ATTACHABLE, got {other:?}"),
    };
    assert_eq!(
        attach(w.add(w.owner, Some(w.club), "theirs", anas).await),
        format!("Media {anas} cannot be attached here.")
    );
    let avatar = media::testing::upload(&w.pool, w.owner.user, "CLUB_AVATAR").await;
    assert!(attach(w.add(w.owner, Some(w.club), "avatar", avatar).await).contains("cannot be attached"));
    assert_eq!(attach(w.add(w.owner, Some(w.club), "ghost", Uuid::now_v7()).await), "Some media do not exist.");

    let new = NewEmoji { name: Some("blank".into()), ..NewEmoji::default() };
    let mut tx = w.pool.begin().await.unwrap();
    let missing = emoji::add(&mut tx, &w.files, w.owner, Some(w.club), Some(new), OffsetDateTime::now_utc()).await;
    assert_eq!(refused(missing), Refusal::ImageRequired);
    drop(tx);
    let mut tx = w.pool.begin().await.unwrap();
    let nothing = emoji::add(&mut tx, &w.files, w.owner, Some(w.club), None, OffsetDateTime::now_utc()).await;
    assert_eq!(refused(nothing), Refusal::NameInvalid, "Java checks the name first");
}

#[tokio::test]
async fn animated_emoji_keep_a_still_poster() {
    let Some(w) = world().await else { return };
    let (gif, still) = (w.image(w.owner).await, w.image(w.owner).await);
    let new = NewEmoji { name: Some("spin".into()), media_id: Some(gif), poster_id: Some(still), animated: Some(true) };
    let mut tx = w.pool.begin().await.unwrap();
    let spin =
        emoji::add(&mut tx, &w.files, w.owner, Some(w.club), Some(new), OffsetDateTime::now_utc()).await.unwrap();
    tx.commit().await.unwrap();
    assert!(spin.animated);
    assert_eq!(spin.poster_url, Some(format!("https://club.invalid/media-public/test/{still}.png")));
    sqlx::query("UPDATE media.media_objects SET status = 'DELETED' WHERE id = $1")
        .bind(gif)
        .execute(&w.pool)
        .await
        .unwrap();
    assert_eq!(w.set(w.ana, Some(w.club)).await.unwrap().emoji, [], "an emoji whose image is gone isn't shown");
}

#[tokio::test]
async fn sets_hold_50_and_archived_clubs_take_none() {
    let Some(w) = world().await else { return };
    sqlx::query(
        "INSERT INTO emoji.emoji (id, club_id, name, media_id, created_by, created_at)
         SELECT gen_random_uuid(), $1, 'e' || n, gen_random_uuid(), $2, now() FROM generate_series(1, 50) n",
    )
    .bind(w.club)
    .bind(w.owner.user)
    .execute(&w.pool)
    .await
    .unwrap();
    let image = w.image(w.owner).await;
    assert_eq!(refused(w.add(w.owner, Some(w.club), "one_more", image).await), Refusal::LimitReached);
    sqlx::query("UPDATE club.clubs SET status = 'ARCHIVED' WHERE id = $1").bind(w.club).execute(&w.pool).await.unwrap();
    assert_eq!(refused(w.add(w.owner, Some(w.club), "late", image).await), Refusal::ClubNotActive);
    assert_eq!(refused(w.add(w.ana, Some(w.club), "late", image).await), Refusal::ManageClub, "the permission first");
}
