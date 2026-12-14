// src/app/api/meeting-report/route.ts

import { LLMClient, buildLLMConfig, ModelNotFoundError } from '@/lib/llm-client';
import { loadConfig } from '@/lib/load-config';
import { NextResponse } from 'next/server';

interface MeetingReportRequest {
  transcript: string;
  translation: string;
  sourceLanguage: string;
  targetLanguage: string;
}

interface ExtractedVocabulary {
  word: string;
  translation: string;
  definition: string;
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  usefulness: string;
}

interface KeyPhrase {
  phrase: string;
  translation: string;
  usage: string;
}

interface TechnicalTerm {
  term: string;
  definition: string;
  field: string;
}

function calculateWordFrequency(text: string): Record<string, number> {
  const words = text.toLowerCase().split(/\s+/);
  const frequency: Record<string, number> = {};
  
  for (const word of words) {
    const cleaned = word.replace(/[^\w]/g, '');
    if (cleaned.length > 2) {
      frequency[cleaned] = (frequency[cleaned] || 0) + 1;
    }
  }
  
  return frequency;
}

function generateSummary(translation: string): string {
  // Return first 200 chars of translation as summary
  return translation.slice(0, 200) + (translation.length > 200 ? '...' : '');
}

/**
 * Small instruct models routinely wrap their "JSON" in ``` fences or lead with
 * a sentence of prose. A strict JSON.parse here used to 500 the ENTIRE report
 * (after paying for all three LLM calls) over one stray fence, so parse
 * defensively and degrade to an empty section instead (2026-12-14 audit).
 */
function parseModelSection<T>(content: string | undefined | null, key: string): T[] {
  if (!content) return [];

  const candidates: string[] = [content.trim()];

  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());

  const braceStart = content.indexOf('{');
  const braceEnd = content.lastIndexOf('}');
  if (braceStart >= 0 && braceEnd > braceStart) {
    candidates.push(content.slice(braceStart, braceEnd + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown> | null;
      const section = parsed ? parsed[key] : undefined;
      if (Array.isArray(section)) return section as T[];
    } catch {
      // try the next candidate
    }
  }

  return [];
}

export async function POST(request: Request) {
  // Body parse OUTSIDE the main try: a malformed JSON body is a client error
  // (400), not a "Failed to generate meeting report" 500 (2026-12-14 audit,
  // same class as the translate/summarize fix).
  let body: MeetingReportRequest;
  try {
    body = (await request.json()) as MeetingReportRequest;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  try {
    const { transcript, translation, sourceLanguage, targetLanguage } = body ?? {};

    if (!transcript) {
      return NextResponse.json(
        { error: 'Transcript is required' },
        { status: 400 }
      );
    }

    // Load config and build LLM client
    const rawConfig = loadConfig();
    const llmConfig = buildLLMConfig(rawConfig);
    const llm = new LLMClient(llmConfig);

    // Pre-flight the pin (2026-12-14 audit): this was the one LLM route that
    // never checked, so a missing/renamed model looked like an infinite hang
    // (Ollama tries to PULL on first call) instead of a clean 503.
    await llm.assertModelAvailable(llmConfig.summarizeModel);

    // Extract vocabulary from the meeting
    const vocabularyPrompt = `Analyze the following ${sourceLanguage} text and extract vocabulary words that would be useful for a language learner.

For each word, provide:
1. The word in ${sourceLanguage}
2. Translation in ${targetLanguage}
3. Definition in ${targetLanguage}
4. Difficulty level (beginner/intermediate/advanced)
5. Why this word is useful

Text:
${transcript}

Respond in JSON format:
{
  "vocabulary": [
    {
      "word": "word",
      "translation": "translation",
      "definition": "definition",
      "difficulty": "beginner|intermediate|advanced",
      "usefulness": "why useful"
    }
  ]
}`;

    const vocabResponse = await llm.chat(llmConfig.summarizeModel, [
      { role: 'user', content: vocabularyPrompt },
    ]);

    const vocabulary = parseModelSection<ExtractedVocabulary>(vocabResponse.content, 'vocabulary');

    // Extract key phrases
    const phrasesPrompt = `Extract key phrases and expressions from the following ${sourceLanguage} text.

For each phrase, provide:
1. The phrase in ${sourceLanguage}
2. Translation in ${targetLanguage}
3. Context/usage notes

Text:
${transcript}

Respond in JSON format:
{
  "phrases": [
    {
      "phrase": "phrase",
      "translation": "translation",
      "usage": "context notes"
    }
  ]
}`;

    const phrasesResponse = await llm.chat(llmConfig.summarizeModel, [
      { role: 'user', content: phrasesPrompt },
    ]);

    const phrases = parseModelSection<KeyPhrase>(phrasesResponse.content, 'phrases');

    // Extract technical terms
    const termsPrompt = `Identify technical or specialized terms from the following text.

For each term, provide:
1. The term
2. Definition
3. Field/domain (e.g., technology, finance, medicine)

Text:
${transcript}

Respond in JSON format:
{
  "terms": [
    {
      "term": "term",
      "definition": "definition",
      "field": "domain"
    }
  ]
}`;

    const termsResponse = await llm.chat(llmConfig.summarizeModel, [
      { role: 'user', content: termsPrompt },
    ]);

    const terms = parseModelSection<TechnicalTerm>(termsResponse.content, 'terms');

    // Calculate word frequency
    const wordFrequency = calculateWordFrequency(transcript);

    return NextResponse.json({
      vocabulary: vocabulary.map((v) => ({
        ...v,
        // A model-invented word missing from the transcript must not throw.
        frequency:
          typeof v?.word === 'string' ? wordFrequency[v.word.toLowerCase()] || 1 : 1,
        isKnown: false,
        isSaved: false,
      })),
      keyPhrases: phrases,
      technicalTerms: terms,
      summary: generateSummary(translation || transcript),
    });
  } catch (error) {
    if (error instanceof ModelNotFoundError) {
      return new Response(error.message, { status: error.statusCode });
    }
        console.error('Meeting report error:', error);
    return NextResponse.json(
      { error: 'Failed to generate meeting report' },
      { status: 500 }
    );
  }
}