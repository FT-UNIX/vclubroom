//! A profile page's clubs against a real database (#597 A; #1206 R6D-3). Skipped without `TEST_DATABASE_URL`.

use clubs::profiles;
use platform::storage::PublicFiles;
use uuid::Uuid;

/// #1206 (R6D-3): an archived club stays on your own profile, marked and last, and leaves everyone else's view of it.
#[tokio::test]
async fn an_archived_club_stays_only_on_your_own_profile() {
    let Some(pool) = platform::testing::database().await else { return };
    let tag = &Uuid::now_v7().simple().to_string()[20..];
    let (fran, mia) = (
        identity::test_person(&pool, &format!("pf{tag}f"), None).await,
        identity::test_person(&pool, &format!("pf{tag}m"), None).await,
    );
    let (working, archived) =
        (clubs::testing::club(&pool, fran, &[mia]).await, clubs::testing::club(&pool, fran, &[mia]).await);
    sqlx::query("UPDATE club.clubs SET status = 'ARCHIVED', name = 'Aaa first by name' WHERE id = $1")
        .bind(archived)
        .execute(&pool)
        .await
        .unwrap();
    let login: String = sqlx::query_scalar("SELECT handle FROM identity.users WHERE id = $1")
        .bind(fran)
        .fetch_one(&pool)
        .await
        .unwrap();
    let files = PublicFiles::new("https://club.invalid");
    let mut c = pool.acquire().await.unwrap();

    let own = profiles::by_login(&mut c, &files, fran, &login).await.unwrap().unwrap();
    let listed: Vec<(Uuid, bool)> = own.clubs.iter().map(|c| (c.id, c.archived)).collect();
    assert_eq!(listed, [(working, false), (archived, true)], "archived last, whatever its name");

    let theirs = profiles::by_login(&mut c, &files, mia, &login).await.unwrap().unwrap();
    let listed: Vec<Uuid> = theirs.clubs.iter().map(|c| c.id).collect();
    assert_eq!(listed, [working], "to anyone else, an archived club isn't listed");
}
