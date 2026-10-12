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
