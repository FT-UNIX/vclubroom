// The "Clubroom is updating" page (updating.html, #1136): mid "Log in with 42" or an app's sign-in, say that logging in
// is what's paused. A file rather than inline, so the content security policy needs no nonce or hash for it.
if (/^\/(oauth2|login\/oauth2|connect)\//.test(location.pathname)) {
  document.getElementById("what").textContent = "Logging in is paused while Clubroom updates. Try again in a minute.";
}
