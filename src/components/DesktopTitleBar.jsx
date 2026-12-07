import { useEffect, useState } from 'react';
import { Minus, Square, X, Copy } from 'lucide-react';
import appIcon from '../../icon.ico';

export default function DesktopTitleBar() {
  const controls = window.anchorMail?.windowControls;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!controls) return;
    controls.isMaximized().then(setMaximized).catch(() => {});
    return controls.onMaximizedChange(setMaximized);
  }, [controls]);

  // The window itself is rounded via CSS (see .app in index.css), but a
  // maximized window should be flush with the screen edges like any other
  // maximized app, so drop the rounding/shadow in that state.
  useEffect(() => {
    document.documentElement.classList.toggle('is-maximized', maximized);
  }, [maximized]);

  if (!controls) return null;

  return (
    <header
      className="desktop-titlebar flex h-9 shrink-0 items-center rounded-t-xl bg-vault-ink-950 text-vault-text-300 select-none"
      onDoubleClick={() => controls.toggleMaximize()}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 px-3.5">
        <img src={appIcon} alt="" className="h-4 w-4 rounded-[4px] object-cover" draggable="false" />
        <span className="truncate text-xs font-medium text-vault-text-400">Anchor Mail</span>
      </div>
      <div className="desktop-window-controls flex items-center gap-1 px-2" onDoubleClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          onClick={() => controls.minimize()}
          className="flex h-7 w-8 items-center justify-center rounded-md text-vault-text-400 transition-colors hover:bg-white/[0.07] hover:text-vault-text-100"
          aria-label="Minimize"
          title="Minimize"
        >
          <Minus className="h-4 w-4" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={() => controls.toggleMaximize().then(setMaximized)}
          className="flex h-7 w-8 items-center justify-center rounded-md text-vault-text-400 transition-colors hover:bg-white/[0.07] hover:text-vault-text-100"
          aria-label={maximized ? 'Restore' : 'Maximize'}
          title={maximized ? 'Restore' : 'Maximize'}
        >
          {maximized ? <Copy className="h-3.5 w-3.5" strokeWidth={1.6} /> : <Square className="h-3.5 w-3.5" strokeWidth={1.6} />}
        </button>
        <button
          type="button"
          onClick={() => controls.close()}
          className="flex h-7 w-7 items-center justify-center rounded-md text-vault-text-400 transition-colors hover:bg-red-600 hover:text-white"
          aria-label="Close to tray"
          title="Close to tray"
        >
          <X className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
}
