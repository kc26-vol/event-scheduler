export function monitorWorkspaceConnection(
  setOnline: (connected: boolean) => void,
  refresh?: () => void,
) {
  let probe: AbortController | undefined;
  let deadline: number | undefined;
  function cancelProbe() {
    window.clearTimeout(deadline);
    probe?.abort();
    probe = undefined;
  }
  function disconnect() {
    cancelProbe();
    setOnline(false);
  }
  async function checkConnection() {
    if (!navigator.onLine) return disconnect();
    if (probe) return;
    const current = new AbortController();
    probe = current;
    deadline = window.setTimeout(disconnect, 60000);
    let reachable = false;
    try {
      reachable = (
        await fetch("/api/health", {
          cache: "no-store",
          signal: current.signal,
        })
      ).ok;
    } catch {}
    if (probe !== current) return;
    window.clearTimeout(deadline);
    probe = undefined;
    const connected = navigator.onLine && reachable;
    setOnline(connected);
    if (connected) refresh?.();
  }

  setOnline(navigator.onLine);
  const interval = window.setInterval(checkConnection, 30000);
  window.addEventListener("online", checkConnection);
  window.addEventListener("offline", disconnect);
  return () => {
    cancelProbe();
    window.clearInterval(interval);
    window.removeEventListener("online", checkConnection);
    window.removeEventListener("offline", disconnect);
  };
}
