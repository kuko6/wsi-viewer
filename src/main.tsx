import ReactDOM from "react-dom/client";

async function start() {
  const minimal = import.meta.env.MODE === 'minimal'
  const [{ default: App }] = await Promise.all([
    minimal ? import('./minimal/MinimalApp.tsx') : import('./App.tsx'),
    minimal ? import('./minimal/minimal.css') : import('./index.css'),
  ])

  ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
}

void start()
