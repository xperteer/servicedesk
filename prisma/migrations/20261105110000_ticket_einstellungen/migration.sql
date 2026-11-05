-- CreateTable: Einstellungen für Tickets (automatisches Schließen gelöster Tickets in der Verwaltung)
CREATE TABLE "TicketSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "autoCloseSolvedAfterDays" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketSettings_pkey" PRIMARY KEY ("id")
);
