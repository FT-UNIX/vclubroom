/** E43-S02: the app is empty until the areas move in (S03 onwards); this page proves the build, image and routing. */
export default function Page() {
  return (
    <main className="mx-auto flex min-h-svh max-w-prose flex-col justify-center gap-3 p-6">
      <img src="/logo.svg" alt="" className="size-12 [image-rendering:pixelated]" />
      <h1 className="font-display text-4xl">Clubroom</h1>
      <p className="text-muted-foreground">The new app is being set up. Pages move here one area at a time.</p>
    </main>
  );
}
