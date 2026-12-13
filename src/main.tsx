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
        <div className="h-screen w-screen flex items-center justify-center p-6 bg-[#F3F8F7] text-[#132628]">
          <div className="max-w-lg w-full bg-white border border-[#F3CDCF] rounded-2xl p-5 space-y-3 shadow-sm">
            <div className="text-[15px] font-semibold text-[#B83742]">
              页面渲染异常
            </div>
            <pre className="p-3 rounded-lg bg-[#F7FAFA] border border-[#DCE7E5] font-mono text-[12px] text-[#132628] overflow-auto max-h-60 whitespace-pre-wrap break-all">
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
