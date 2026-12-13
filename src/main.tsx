import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-screen w-screen flex items-center justify-center p-6 bg-[#E3EAE9] text-[#1B2C2E]">
          <div className="max-w-lg w-full bg-[#F3F6F6] border border-[#E3B9BC] rounded-2xl p-5 space-y-3 shadow-sm">
            <div className="text-[15px] font-semibold text-[#AA303B]">
              页面渲染异常
            </div>
            <pre className="p-3 rounded-lg bg-[#E8EEED] border border-[#C4D2D0] font-mono text-[12px] text-[#1B2C2E] overflow-auto max-h-60 whitespace-pre-wrap break-all">
              {this.state.error.message}
              {this.state.error.stack ? `\n${this.state.error.stack}` : ''}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-8 px-4 cb-btn-primary text-[13px] font-medium"
            >
              重新加载
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
