-- Aufgaben (Checkliste) an Tickets, auf Wunsch von der KI vorgeschlagen.

-- AlterEnum
ALTER TYPE "AiPurpose" ADD VALUE 'TASKS_SUGGEST';

-- CreateEnum
CREATE TYPE "TicketTaskSource" AS ENUM ('MANUAL', 'AI');

-- CreateTable
CREATE TABLE "TicketTask" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "note" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "doneAt" TIMESTAMP(3),
    "doneById" TEXT,
    "assigneeId" TEXT,
    "dueAt" TIMESTAMP(3),
    "source" "TicketTaskSource" NOT NULL DEFAULT 'MANUAL',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketTask_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TicketTask_ticketId_position_idx" ON "TicketTask"("ticketId", "position");
CREATE INDEX "TicketTask_assigneeId_done_idx" ON "TicketTask"("assigneeId", "done");
ALTER TABLE "TicketTask" ADD CONSTRAINT "TicketTask_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TicketTask" ADD CONSTRAINT "TicketTask_doneById_fkey" FOREIGN KEY ("doneById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TicketTask" ADD CONSTRAINT "TicketTask_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TicketTask" ADD CONSTRAINT "TicketTask_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
