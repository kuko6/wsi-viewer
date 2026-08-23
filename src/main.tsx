import ReactDOM from "react-dom/client";

async function start() {
  const minimal = import.meta.env.MODE === 'minimal'
  const [{ default: App }] = await Promise.all([
    minimal ? import('./minimal/MinimalApp.tsx') : import('./App.tsx'),
    minimal ? import('./minimal/minimal.css') : import('./index.css'),
  ])

  // Deliberately NOT wrapped in <StrictMode>: its dev-only double-mount
  // violates the pane pool's single-mount assumption (the unmount cleanup
  // marks all pane runtimes dead, and the surviving refs never re-provision).
  // Making the pool idempotent for a mode that is a no-op in production
  // isn't worth it; see useMinimalPanePool.ts's teardown contract.
  ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
}

void start()
