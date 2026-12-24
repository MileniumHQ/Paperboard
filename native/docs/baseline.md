# Baseline: Paperboard v0.5.0 (Electron app, Bun daemon, Go supervisor)

Work in progress. Scripts are in [`../bench`](../bench).

| Measurement | Median | Min | Max | Runs |
| --- | --- | --- | --- | --- |
| Launch to first window mapped | 466 ms | 437 ms | 677 ms | 12 |
| Launch to Home listing 5 panels | 602 ms | 550 ms | 784 ms | 12 |
| Daemon to accepting connections, 5 panels | 109 ms | 93 ms | 240 ms | 15 |
| Daemon to accepting connections, no panels | 100 ms | 92 ms | 186 ms | 15 |
