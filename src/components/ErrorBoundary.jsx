import React from 'react';

// Without this, a single uncaught error ANYWHERE in the render tree (a null
// field on a malformed message, a decrypt hiccup, etc.) unmounts the whole
// app with no recovery and no record of what happened - which is exactly
// what "keeps crashing, no clear pattern" looks like from the outside.
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('[ErrorBoundary]', error, info?.componentStack);
    try {
      fetch('https://anchormail.top/api/client-error', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: String(error?.message || error),
          stack: String(error?.stack || ''),
          componentStack: String(info?.componentStack || ''),
          platform: window.anchorMail?.isMobile ? 'android' : (window.anchorMail ? 'desktop' : 'web'),
          appVersion: window.anchorMail?.appVersion || ''
        })
      }).catch(() => {});
    } catch {}
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-screen w-full flex-col items-center justify-center gap-4 bg-vault-ink-950 p-6 text-center text-vault-text-100">
        <p className="text-lg font-semibold">Something went wrong.</p>
        <p className="max-w-sm text-sm text-vault-text-500">
          AnchorMail hit an unexpected error and had to stop. Your mail is safe - reload to try again.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-lg bg-vault-brass-500 px-4 py-2 text-sm font-semibold text-vault-ink-950 hover:bg-vault-brass-500/90"
        >
          Reload
        </button>
      </div>
    );
  }
}
