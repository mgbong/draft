const reconnectPage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connect to Wi-Fi | Biyahero</title>
  <style>
    body { margin: 0; background: #0B1120; color: #F8FAFC; font: 1rem/1.5 system-ui, sans-serif; }
    main { display: flex; flex-wrap: wrap; gap: 1rem; max-width: 32rem; margin: 12vh auto; padding: 1.5rem; }
    h1, p { width: 100%; margin: 0; }
    a { padding: .65rem 1rem; border-radius: .5rem; background: #F97316; color: #0B1120; font-weight: 700; }
    a:focus-visible { outline: 2px solid #FB923C; outline-offset: 2px; }
  </style>
</head>
<body>
  <main>
    <h1>Connect to Biyahero’s Wi-Fi</h1>
    <p>Join the right Wi-Fi network and make sure Biyahero is running on the host PC.</p>
    <a href="">Try again</a>
  </main>
</body>
</html>`;

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.mode !== "navigate" || request.method !== "GET") return;

  // Always ask the server. Trip pages and account pages stay off the offline app.
  event.respondWith(fetch(request, {cache: "no-store"}).catch(() => {
    return new Response(reconnectPage, {
      status: 503,
      headers: {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"},
    });
  }));
});
