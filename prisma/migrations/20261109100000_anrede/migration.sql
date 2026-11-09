-- Anrede der Ansprechpartner und Vorbelegung der Antworten mit der Anrede.

-- CreateEnum
CREATE TYPE "ContactSalutation" AS ENUM ('MR', 'MS');

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN "salutation" "ContactSalutation";

-- AlterTable
ALTER TABLE "TicketSettings" ADD COLUMN "replyGreeting" BOOLEAN NOT NULL DEFAULT true;
