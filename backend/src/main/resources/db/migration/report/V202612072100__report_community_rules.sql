-- E42-S10: the community rules, editable by admins. Every published version is kept; the newest is what /rules shows.
-- body is Markdown without the title (the page has it). published_by is null for the first version, the text the owner
-- approved on 7 December 2026 (U-24).
create table report.community_rules (
    version      int primary key check (version > 0),
    body         text not null check (length(btrim(body)) between 1 and 20000),
    note         text check (note is null or length(note) <= 300),
    published_by uuid,
    published_at timestamptz not null
);

insert into report.community_rules (version, body, note, published_by, published_at)
values (1, $rules$Clubroom is where 42 Lisboa students, staff, alumni and guests meet, run clubs and help each other. It follows the same spirit as the campus: we want everyone to feel welcome and respected, online and offline.

**The 42 Code of Conduct comes first.** Everything in the 42 Lisboa Code of Conduct and in The Hitchhiker's Guide to 42 Lisboa and 42 Porto applies here too. These rules build on it for life online. Clubs can add their own rules on top, never weaker ones.

These rules apply everywhere in Clubroom: clubs, chats, messages, the Community, profiles, pictures and emoji.

## 1. Be respectful

Treat your peers, the staff and everyone here with respect, even when you're frustrated. Disagree with ideas, not with people. There's a person behind every name.

## 2. Zero tolerance for harassment and hate

Not allowed, even as a joke:

- insults, threats, violence or anything meant to degrade someone;
- discrimination or hate against anyone for their sex, origin, ethnicity, beliefs, physical appearance or lifestyle, and xenophobic, revisionist or war crime apologia content;
- unwelcome sexual attention or sexually charged messages;
- harassment of any kind. If someone asks you to stop, stop.

## 3. Keep it safe for everyone

No sexual content, graphic violence or gore anywhere, including profile pictures, banners and custom emoji.

## 4. Respect privacy

Don't post or share other people's personal information, photos or private messages without their permission. Don't share private or internal information from 42 Lisboa, its students, staff or partners (internal documents, school materials, data) without the staff's permission.

## 5. Be honest

**Honesty always.** Help each other understand projects, but don't share or ask for finished solutions, and don't use Clubroom to arrange anything the Guide counts as cheating, like remote or group evaluations. If you can't explain it yourself, it isn't yours.

## 6. Be yourself

Don't pretend to be another person, a club or the staff. One account per person: if you ended up with two, ask support to merge them.

## 7. Be open, and be online and offline

Help without waiting to be asked: there's no competition here. Clubroom is a way to meet people, not to replace meeting them, so take it to campus too.

## 8. Write in English in shared spaces

Write in English in the Community and other spaces open to everyone, so everybody can follow and join in. Clubs and private conversations can use any language they like.

## 9. No spam, scams or piracy

No ads, chain messages, phishing links or mass messages; share your project where it fits, like the Community's Projects topic. No requests for help with piracy, hacking outside the pedagogical scope, or anything that infringes intellectual property. Nothing that breaks Portuguese law.

## When something's wrong

If you can, point it out to the person in a friendly way, as the Guide suggests. If that doesn't work, or you don't feel comfortable, use **Report** on the message, post, profile or picture. Moderators and admins look at every report. Reports are private: the person you report isn't told who reported them.

Depending on what happened, we may remove the content, remove someone from a club, or disable an account. You'll get a notice if we act on something of yours. If you think we got it wrong, open a ticket in **Help & feedback** and tell us why.

**Clubroom moderation doesn't replace the school's.** For anything serious, like harassment, threats or your safety, also tell the 42 Lisboa staff in person or at marvin@42lisboa.com, or use the school's anonymous whistleblower channel (see the Hitchhiker's Guide). The school's own consequences (community service, strikes, suspension) are decided by the staff, not by Clubroom.

**Don't panic.** Most problems are solved by talking. When in doubt, ask.$rules$, null, null, timestamptz '2026-12-07 12:00:00+00');
