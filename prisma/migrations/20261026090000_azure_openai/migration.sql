-- Azure OpenAI als dritter Anbieter des Sprachmodells (neben Amazon Bedrock und der Anthropic API).
-- Endpunkt und Schlüssel der Azure-OpenAI-Ressource sind dieselben wie für die Embeddings; neu ist nur der Name
-- des Chat-Deployments. Der Enum-Wert AZURE_OPENAI existiert bereits (Embeddings).

-- AlterTable
ALTER TABLE "AiSettings" ADD COLUMN     "azureChatDeployment" TEXT;

-- Anbieter des Sprachmodells: zusätzlich AZURE_OPENAI.
ALTER TABLE "AiSettings" DROP CONSTRAINT "AiSettings_llm_provider";
ALTER TABLE "AiSettings" ADD CONSTRAINT "AiSettings_llm_provider" CHECK ("llmProvider" IS NULL OR "llmProvider" IN ('BEDROCK', 'ANTHROPIC', 'AZURE_OPENAI'));
