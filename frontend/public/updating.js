// The "Clubroom is updating" page (updating.html, #1136). A file rather than inline, so the content security policy
// needs no nonce or hash for it.
var signingIn = /^\/(oauth2|login\/oauth2|connect)\//.test(location.pathname);
// The 42 login's return (/login/oauth2/code/…) works once: trying it again fails, so its way back is the login page
var callback = /^\/login\/oauth2\//.test(location.pathname);
if (signingIn) {
  document.getElementById("what").textContent = "Logging in is paused while Clubroom updates. Try again in a minute.";
}
if (callback) document.getElementById("again").setAttribute("href", "/login");

// DZ-7: ask every 10 s, and reload only once the site answers, so the page never flashes an error between tries
var target = callback ? "/login" : location.href;
setInterval(function () {
  fetch(target, { method: "HEAD", cache: "no-store", credentials: "same-origin", redirect: "manual" }).then(function (r) {
    if (r.type === "opaqueredirect" || (r.status > 0 && r.status < 500)) location.assign(target);
  }, function () { /* still away, or offline: the next tick tries again */ });
}, 10000);
