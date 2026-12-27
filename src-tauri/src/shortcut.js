// Runs in the window and in the frame of the match, because keys pressed in a frame
// don't reach the window around it. Leave Escape in the window to native dialogs.
(() => {
  const mac = navigator.platform.startsWith("Mac");
  const onKeydown = (event) => {
    const { key, altKey, ctrlKey, metaKey, shiftKey, repeat } = event;
    if (window !== top && key === "Escape" && !altKey && !shiftKey && !ctrlKey && !metaKey) {
      if (!repeat) top.postMessage("return-to-library", "*");
      return;
    }
    const only = mac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
    if (!only || altKey || shiftKey || key.toLowerCase() !== "b") return;
    event.preventDefault();
    // `App.vue` listens for this. It has no secrets, so any window may get it.
    if (!repeat) top.postMessage("toggle-list", "*");
  };
  // Before the page's own listeners, because one of them could stop the event.
  addEventListener("keydown", onKeydown, true);
})();
