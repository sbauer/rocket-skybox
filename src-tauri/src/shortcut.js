// Runs in the window and in the frame of the match, because keys pressed in a frame
// don't reach the window around it. It only takes this one shortcut. The match page
// uses no keys together with Ctrl or Cmd.
(() => {
  const mac = navigator.platform.startsWith("Mac");
  addEventListener("keydown", (event) => {
    const { key, altKey, ctrlKey, metaKey, shiftKey, repeat } = event;
    const only = mac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
    if (!only || altKey || shiftKey || key.toLowerCase() !== "b") return;
    event.preventDefault();
    // `App.vue` listens for this. It has no secrets, so any window may get it.
    if (!repeat) top.postMessage("toggle-list", "*");
  });
})();
