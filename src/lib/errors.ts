/** Fachliche Fehler mit stabilem Code und HTTP-Status. Meldungen sind für Benutzer bestimmt (Deutsch). */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Nicht angemeldet.") {
    super("unauthorized", message, 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Keine Berechtigung für diese Aktion.") {
    super("forbidden", message, 403);
  }
}

export class NotFoundError extends AppError {
  constructor(what = "Eintrag") {
    super("not_found", `${what} wurde nicht gefunden.`, 404);
  }
}

export class ConflictError extends AppError {
  constructor(message: string, details?: unknown) {
    super("conflict", message, 409, details);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super("validation", message, 400, details);
  }
}

/** Die E-Mail-Anbindung ist nicht eingerichtet (`MAIL_MAILBOX` nicht gesetzt). */
export class MailDisabledError extends AppError {
  constructor(message = "Die E-Mail-Anbindung ist nicht eingerichtet. Ohne konfiguriertes Support-Postfach (MAIL_MAILBOX) können keine E-Mails gesendet oder abgerufen werden.") {
    super("mail_disabled", message, 409);
  }
}

/** Microsoft Graph ist nicht erreichbar oder hat den Zugriff verweigert; die Meldung nennt die Ursache. */
export class MailServiceError extends AppError {
  constructor(message: string, details?: unknown) {
    super("mail_unavailable", message, 502, details);
  }
}

/** Zu viele Anfragen in kurzer Zeit (Ratenbegrenzung). */
export class TooManyRequestsError extends AppError {
  constructor(message = "Zu viele Anfragen. Bitte später erneut versuchen.") {
    super("rate_limited", message, 429);
  }
}
