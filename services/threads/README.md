# Thread routes

The production admin service is maintained outside this repository. Copy threads.js and threads.test.js beside its social.js, then run node threads.test.js with the admin service dependencies. In the social.js factory, after the auth, col and big helpers are initialized, register the routes once.

```js
require("./threads")(app, { auth, col, big, publishEvent, canManage, MANAGE_SERVER });
```

Preserve this line on admin upgrades. Restart the admin service and check that a POST with an empty JSON object returns 401 on /api/social/public/thread/settings and /api/social/public/thread/create. A 404 indicates missing routes. On a test server verify owner settings, private membership, channel visibility and role restrictions before accepting the upgrade.
