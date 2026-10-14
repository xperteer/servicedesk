import pino from "pino";

const level = process.env.LOG_LEVEL || (process.env.NODE_ENV === "test" ? "silent" : "info");
const pretty = process.env.NODE_ENV !== "production" && process.env.LOG_PRETTY !== "false";

/** Strukturiertes Logging (JSON in Produktion). Sensible Felder werden geschwärzt. */
export const logger = pino({
  level,
  base: { service: process.env.SD_SERVICE_NAME ?? "web" },
  redact: {
    paths: ["*.password", "*.token", "*.secret", "*.clientSecret", "*.client_secret", "*.accessToken", "*.access_token", "*.authorization", "*.apiKey", "*.cookie", "req.headers.cookie", "req.headers.authorization"],
    censor: "[geschwärzt]",
  },
  ...(pretty ? { transport: { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss.l", ignore: "pid,hostname,service" } } } : {}),
});

export type Logger = typeof logger;
