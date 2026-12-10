if (window.isSecureContext && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/app-worker.js").catch((error) => {
    console.warn("Biyahero could not set up the home screen app.", error);
  });
}
