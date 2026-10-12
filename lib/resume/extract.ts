import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";

export const MAX_RESUME_BYTES = 8 * 1024 * 1024;

export const RESUME_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
} as const;
export type ResumeKind = keyof typeof RESUME_TYPES;

export class ResumeFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResumeFileError";
  }
}

/**
 * Decides the file type from its bytes, not from the name or the browser's
 * claimed MIME type, and rejects anything that is not a real PDF/DOCX/text file.
 */
export function detectResumeKind(buffer: Buffer, filename: string): ResumeKind {
  if (buffer.length === 0) throw new ResumeFileError("The file is empty.");
  if (buffer.length > MAX_RESUME_BYTES) throw new ResumeFileError("The file is larger than 8 MB.");

  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const head = buffer.subarray(0, 8);

  if (head.subarray(0, 5).toString("latin1") === "%PDF-") {
    if (ext !== "pdf") throw new ResumeFileError("The file content is a PDF but the extension is not .pdf.");
    return "pdf";
  }
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    // A .docx is a zip that contains word/document.xml.
    if (ext !== "docx" || !buffer.includes(Buffer.from("word/document.xml"))) {
      throw new ResumeFileError("Only Word .docx documents are supported (not other zip-based files).");
    }
    return "docx";
  }
  if (ext === "txt") {
    if (buffer.includes(0)) throw new ResumeFileError("This does not look like a plain-text file.");
    const text = buffer.toString("utf8");
    if (text.includes("�")) throw new ResumeFileError("The text file is not valid UTF-8.");
    return "txt";
  }
  if (ext === "doc") throw new ResumeFileError("Legacy .doc files are not supported. Save the resume as .docx or PDF.");
  throw new ResumeFileError("Unsupported file. Upload a PDF, DOCX or TXT resume.");
}

export type ExtractedResume = {
  kind: ResumeKind;
  text: string;
  pages: number | null;
  /** True when a PDF has pages but almost no text layer (a scan). */
  needsOcr: boolean;
};

function normalise(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\u0000/g, "")
    .trim();
}

export async function extractResumeText(buffer: Buffer, filename: string): Promise<ExtractedResume> {
  const kind = detectResumeKind(buffer, filename);

  if (kind === "txt") {
    return { kind, text: normalise(buffer.toString("utf8")), pages: null, needsOcr: false };
  }

  if (kind === "docx") {
    try {
      const result = await mammoth.extractRawText({ buffer });
      return { kind, text: normalise(result.value), pages: null, needsOcr: false };
    } catch {
      throw new ResumeFileError("The DOCX file could not be read. It may be corrupted or password protected.");
    }
  }

  try {
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { totalPages, text } = await extractText(pdf, { mergePages: true });
    const clean = normalise(text);
    // Under ~80 characters per page means there is effectively no text layer.
    const needsOcr = clean.length < Math.max(80, totalPages * 80);
    return { kind, text: clean, pages: totalPages, needsOcr };
  } catch {
    throw new ResumeFileError("The PDF could not be read. It may be corrupted or password protected.");
  }
}
