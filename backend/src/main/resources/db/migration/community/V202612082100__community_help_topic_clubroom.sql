-- E63-S02: the platform is Clubroom now (U-45). The Help topic's description, seeded in V202612022300, says so; only
-- when it is still the seeded text, so an admin's own wording stays.
update community.topics
set description = 'Questions about Clubroom, 42 and campus life'
where slug = 'help' and description = 'Questions about Virtual Clubroom, 42 and campus life';
