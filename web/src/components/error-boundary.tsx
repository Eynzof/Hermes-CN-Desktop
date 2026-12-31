import { canGiveFeedback, crashSeed } from "@/lib/feedback";
import { openFeedback } from "@/stores/feedback";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { debugBus } from "@/lib/debug-bus";
import { classifyFrontendBoundaryError, recordStabilityError } from "@/lib/telemetry-stability";
import styles from "./error-boundary.module.css";

interface Props {
  children: ReactNode;
  /** Changing this value (e.g. current route pathname) automatically clears a prior error. */
  resetKey?: string;
}

interface State {
  error: Error | null;
  prevResetKey?: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, prevResetKey: this.props.resetKey };

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey !== state.prevResetKey) {
      return { error: null, prevResetKey: props.resetKey };
    }
    return null;
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    recordStabilityError("frontend_boundary", classifyFrontendBoundaryError(error));
    debugBus.push({
      type: "exception",
      level: "error",
      summary: `[ErrorBoundary] ${error.message}`,
      payload: { stack: error.stack, componentStack: info.componentStack },
    });
  }

  private handleRetry = () => {
    this.setState({ error: null });
  };

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.error) {
      return (
        <div className={styles.container}>
          <div className={styles.card}>
            <h2 className={styles.title}>页面出错了</h2>
            <p className={styles.message}>{this.state.error.message}</p>
            <div className={styles.actions}>
              <button type="button" className={styles.button} onClick={this.handleRetry}>
                重试
              </button>
              {canGiveFeedback() && (
                <button type="button" className={styles.buttonSecondary} onClick={() => openFeedback(crashSeed(
                  this.state.error?.name ?? "Error", this.props.resetKey ?? (location.hash || location.pathname),
                ))}>上报此崩溃</button>
              )}
              <button type="button" className={styles.buttonSecondary} onClick={this.handleReload}>
                刷新页面
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
