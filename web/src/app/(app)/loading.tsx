/** Shown instantly while a page's numbers load, so a slow connection never looks like a broken app. */
export default function Loading() {
  return (
    <main className="space-y-3 p-3" aria-busy="true" aria-label="Loading">
      <div className="h-32 animate-pulse rounded-3xl bg-mist" />
      <div className="grid grid-cols-2 gap-3">
        <div className="h-24 animate-pulse rounded-2xl bg-mist" />
        <div className="h-24 animate-pulse rounded-2xl bg-mist" />
        <div className="h-24 animate-pulse rounded-2xl bg-mist" />
        <div className="h-24 animate-pulse rounded-2xl bg-mist" />
      </div>
      <div className="h-48 animate-pulse rounded-3xl bg-mist" />
    </main>
  );
}
