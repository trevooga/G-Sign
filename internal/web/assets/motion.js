(function (scope) {
  "use strict";
  const reduced = () =>
    scope.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  function close(dialog, action = () => dialog.close()) {
    if (dialog.dataset.closing) return;
    dialog.dataset.closing = "1";
    if (reduced() || !dialog.animate) {
      action();
      delete dialog.dataset.closing;
      return;
    }
    dialog
      .animate(
        [
          { opacity: 1, transform: "translateY(0) scale(1)" },
          { opacity: 0, transform: "translateY(12px) scale(.98)" },
        ],
        { duration: 160, easing: "ease-in", fill: "forwards" },
      )
      .finished.then(() => {
        action();
        delete dialog.dataset.closing;
      });
  }
  document.addEventListener(
    "cancel",
    (e) => {
      if (e.target.tagName === "DIALOG") {
        e.preventDefault();
        close(e.target);
      }
    },
    true,
  );
  scope.GSignMotion = { close };
})(window);
