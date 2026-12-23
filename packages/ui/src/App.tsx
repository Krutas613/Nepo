import { useEffect, useState, type ReactElement } from 'react';
import { ContentError } from './sim/content.js';
import { GameProvider } from './sim/hooks.js';
import { GameStore } from './sim/store.js';
import { Shell } from './views/Shell.js';

function createStore(): GameStore | ContentError {
  try {
    return new GameStore();
  } catch (error) {
    if (error instanceof ContentError) return error;
    throw error;
  }
}

/** Owns the single `GameStore` for the page's lifetime. */
export function App(): ReactElement {
  const [store] = useState(createStore);
  useEffect(() => {
    // The store is created in state (StrictMode double-invokes effects, not initializers); pause on unmount.
    return () => {
      if (store instanceof GameStore) store.pause();
    };
  }, [store]);
  if (store instanceof ContentError) {
    return (
      <div className="app-main" role="alert">
        <h1>The game data is invalid</h1>
        <ul className="content-issues">
          {store.issues.map((issue) => (
            <li key={issue} className="num">
              {issue}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <GameProvider store={store}>
      <Shell />
    </GameProvider>
  );
}
