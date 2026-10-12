"use client";

import { useState } from "react";
import { saveProfile } from "@/lib/actions/settings";
import type { CandidateProfile, ProfileField } from "@/lib/resume/schema";
import { ActionMessage, useAction } from "./client";
import { Badge, Button, Card, Input, Notice, Textarea } from "./ui";

const PROVENANCE: Record<string, { label: string; tone: "success" | "info" | "neutral" | "warning"; help: string }> = {
  explicit: { label: "From resume", tone: "success", help: "Stated in your resume" },
  derived: { label: "AI-derived", tone: "warning", help: "Inferred by AI from your resume. Check it." },
  missing: { label: "Missing", tone: "neutral", help: "Not found in your resume" },
  user_confirmed: { label: "Confirmed by you", tone: "info", help: "Entered or corrected by you" },
};

function Provenance({ value, evidence }: { value: string; evidence?: string }) {
  const p = PROVENANCE[value] ?? PROVENANCE.missing;
  return (
    <Badge tone={p.tone} title={evidence ? `${p.help}: "${evidence}"` : p.help}>
      {p.label}
    </Badge>
  );
}

function FieldRow({
  label,
  field,
  onChange,
  multiline,
  hint,
}: {
  label: string;
  field: ProfileField;
  onChange: (value: string) => void;
  multiline?: boolean;
  hint?: string;
}) {
  const id = `pf-${label.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-muted">
          {label}
        </label>
        <span className="flex items-center gap-1.5">
          {field.provenance !== "missing" && field.confidence === "low" ? <Badge tone="warning">Low confidence</Badge> : null}
          <Provenance value={field.provenance} evidence={field.evidence} />
        </span>
      </div>
      {multiline ? (
        <Textarea id={id} rows={3} value={field.value} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <Input id={id} value={field.value} onChange={(e) => onChange(e.target.value)} placeholder={field.provenance === "missing" ? "Not in your resume" : undefined} />
      )}
      {hint ? <p className="mt-1 text-xs text-faint">{hint}</p> : null}
    </div>
  );
}

type Column<T> = { key: keyof T & string; label: string; wide?: boolean; list?: boolean };

/** Generic editor for the list sections (employment, education, ...). */
function ListSection<T extends { provenance: string }>({
  title,
  items,
  columns,
  blank,
  onChange,
  itemLabel,
}: {
  title: string;
  items: T[];
  columns: Column<T>[];
  blank: T;
  onChange: (next: T[]) => void;
  itemLabel: (item: T) => string;
}) {
  const update = (index: number, key: keyof T, value: unknown) => onChange(items.map((item, i) => (i === index ? { ...item, [key]: value } : item)));
  return (
    <Card className="px-4 py-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">
          {title} <span className="font-normal text-faint">({items.length})</span>
        </h2>
        <Button size="sm" onClick={() => onChange([...items, { ...blank }])}>
          Add
        </Button>
      </div>
      {items.length === 0 ? <p className="text-sm text-muted">None found in your resume.</p> : null}
      <div className="space-y-4">
        {items.map((item, index) => (
          <div key={index} className="rounded-md border border-border p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <Provenance value={item.provenance} />
              <Button size="sm" variant="ghost" onClick={() => onChange(items.filter((_, i) => i !== index))} aria-label={`Remove ${itemLabel(item) || title}`}>
                Remove
              </Button>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {columns.map((col) => {
                const raw = item[col.key] as unknown;
                const id = `${title}-${index}-${col.key}`;
                return (
                  <div key={col.key} className={col.wide || col.list ? "sm:col-span-2" : ""}>
                    <label htmlFor={id} className="mb-1 block text-xs text-muted">
                      {col.label}
                    </label>
                    {col.list ? (
                      <Textarea
                        id={id}
                        rows={Math.min(6, Math.max(2, (raw as string[]).length))}
                        value={(raw as string[]).join("\n")}
                        onChange={(e) => update(index, col.key, e.target.value.split("\n"))}
                        placeholder="One per line"
                      />
                    ) : (
                      <Input id={id} value={String(raw ?? "")} onChange={(e) => update(index, col.key, e.target.value)} />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

const SKILL_CATEGORIES: [CandidateProfile["skills"][number]["category"], string][] = [
  ["language", "Programming languages"],
  ["framework", "Frameworks and libraries"],
  ["database", "Databases"],
  ["api_integration", "APIs and integrations"],
  ["cloud_devops", "Cloud and deployment"],
  ["ai_automation", "AI and automation"],
  ["tool", "Tools"],
  ["other", "Other"],
];

export function ProfileEditor({ initial, confirmed }: { initial: CandidateProfile; confirmed: boolean }) {
  const [profile, setProfile] = useState(initial);
  const [newSkill, setNewSkill] = useState("");
  const { pending, result, run } = useAction();

  const setContact = (key: keyof CandidateProfile["contact"]) => (value: string) =>
    setProfile((p) => ({ ...p, contact: { ...p.contact, [key]: { ...p.contact[key], value } } }));
  const setScalar = (key: "headline" | "summary" | "years_of_experience" | "work_authorization" | "notice_period") => (value: string) =>
    setProfile((p) => ({ ...p, [key]: { ...p[key], value } }));

  const clean = (): CandidateProfile => ({
    ...profile,
    employment: profile.employment.map((e) => ({ ...e, highlights: e.highlights.map((h) => h.trim()).filter(Boolean) })),
    projects: profile.projects.map((p) => ({ ...p, technologies: p.technologies.map((t) => t.trim()).filter(Boolean) })),
  });

  const addSkill = () => {
    const name = newSkill.trim();
    if (!name || profile.skills.some((s) => s.name.toLowerCase() === name.toLowerCase())) return setNewSkill("");
    setProfile((p) => ({ ...p, skills: [...p.skills, { name, category: "other", evidence: "", provenance: "user_confirmed" }] }));
    setNewSkill("");
  };

  return (
    <div className="space-y-5">
      {profile.review_flags.length > 0 ? (
        <Notice tone="warning" title="Please check these before confirming">
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {profile.review_flags.map((flag, i) => (
              <li key={i}>{flag.message}</li>
            ))}
          </ul>
        </Notice>
      ) : null}

      <Card className="px-4 py-4">
        <h2 className="mb-3 text-sm font-semibold">Contact</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow label="Full name" field={profile.contact.full_name} onChange={setContact("full_name")} />
          <FieldRow label="Email" field={profile.contact.email} onChange={setContact("email")} />
          <FieldRow label="Phone" field={profile.contact.phone} onChange={setContact("phone")} />
          <FieldRow label="Current location" field={profile.contact.location} onChange={setContact("location")} />
          <FieldRow label="LinkedIn" field={profile.contact.linkedin_url} onChange={setContact("linkedin_url")} />
          <FieldRow label="GitHub" field={profile.contact.github_url} onChange={setContact("github_url")} />
          <FieldRow label="Portfolio" field={profile.contact.portfolio_url} onChange={setContact("portfolio_url")} />
        </div>
      </Card>

      <Card className="px-4 py-4">
        <h2 className="mb-3 text-sm font-semibold">Professional summary</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow label="Professional title" field={profile.headline} onChange={setScalar("headline")} />
          <FieldRow label="Years of experience" field={profile.years_of_experience} onChange={setScalar("years_of_experience")} hint="A number, for example 4.5" />
          <div className="sm:col-span-2">
            <FieldRow label="Summary" field={profile.summary} onChange={setScalar("summary")} multiline />
          </div>
          <FieldRow
            label="Work authorization"
            field={profile.work_authorization}
            onChange={setScalar("work_authorization")}
            hint="Only what you state here is ever used. It is never inferred from your location."
          />
          <FieldRow label="Notice period" field={profile.notice_period} onChange={setScalar("notice_period")} />
        </div>
      </Card>

      <Card className="px-4 py-4">
        <h2 className="mb-3 text-sm font-semibold">
          Skills <span className="font-normal text-faint">({profile.skills.length})</span>
        </h2>
        <div className="space-y-3">
          {SKILL_CATEGORIES.map(([category, label]) => {
            const skills = profile.skills.filter((s) => s.category === category);
            if (skills.length === 0) return null;
            return (
              <div key={category}>
                <p className="mb-1.5 text-xs text-muted">{label}</p>
                <div className="flex flex-wrap gap-1.5">
                  {skills.map((skill) => (
                    <span
                      key={skill.name}
                      title={skill.evidence ? `Evidence: ${skill.evidence}` : PROVENANCE[skill.provenance]?.help}
                      className="inline-flex items-center gap-1 rounded bg-surface-2 px-2 py-0.5 text-xs"
                    >
                      {skill.name}
                      <button
                        type="button"
                        aria-label={`Remove ${skill.name}`}
                        className="text-faint hover:text-danger"
                        onClick={() => setProfile((p) => ({ ...p, skills: p.skills.filter((s) => s.name !== skill.name) }))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
          <div className="flex max-w-sm gap-2 pt-1">
            <Input
              aria-label="Add a skill"
              placeholder="Add a skill you actually have"
              value={newSkill}
              onChange={(e) => setNewSkill(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addSkill();
                }
              }}
            />
            <Button onClick={addSkill}>Add</Button>
          </div>
        </div>
      </Card>

      <ListSection
        title="Employment"
        items={profile.employment}
        itemLabel={(e) => `${e.title} at ${e.company}`}
        blank={{ company: "", title: "", start_date: "", end_date: "", is_current: false, location: "", highlights: [], provenance: "user_confirmed" as const }}
        onChange={(employment) => setProfile((p) => ({ ...p, employment }))}
        columns={[
          { key: "title", label: "Job title" },
          { key: "company", label: "Company" },
          { key: "start_date", label: "Start date" },
          { key: "end_date", label: "End date (blank if current)" },
          { key: "location", label: "Location", wide: true },
          { key: "highlights", label: "Highlights", list: true },
        ]}
      />
      <ListSection
        title="Education"
        items={profile.education}
        itemLabel={(e) => `${e.degree} ${e.institution}`}
        blank={{ institution: "", degree: "", field_of_study: "", start_date: "", end_date: "", provenance: "user_confirmed" as const }}
        onChange={(education) => setProfile((p) => ({ ...p, education }))}
        columns={[
          { key: "degree", label: "Degree" },
          { key: "field_of_study", label: "Field of study" },
          { key: "institution", label: "Institution", wide: true },
          { key: "start_date", label: "Start" },
          { key: "end_date", label: "End" },
        ]}
      />
      <ListSection
        title="Projects"
        items={profile.projects}
        itemLabel={(p) => p.name}
        blank={{ name: "", description: "", url: "", technologies: [], provenance: "user_confirmed" as const }}
        onChange={(projects) => setProfile((p) => ({ ...p, projects }))}
        columns={[
          { key: "name", label: "Name" },
          { key: "url", label: "URL" },
          { key: "description", label: "Description", wide: true },
          { key: "technologies", label: "Technologies", list: true },
        ]}
      />
      <ListSection
        title="Certifications"
        items={profile.certifications}
        itemLabel={(c) => c.name}
        blank={{ name: "", issuer: "", date: "", provenance: "user_confirmed" as const }}
        onChange={(certifications) => setProfile((p) => ({ ...p, certifications }))}
        columns={[
          { key: "name", label: "Certification", wide: true },
          { key: "issuer", label: "Issuer" },
          { key: "date", label: "Date" },
        ]}
      />
      <ListSection
        title="Languages"
        items={profile.languages}
        itemLabel={(l) => l.name}
        blank={{ name: "", proficiency: "", provenance: "user_confirmed" as const }}
        onChange={(languages) => setProfile((p) => ({ ...p, languages }))}
        columns={[
          { key: "name", label: "Language" },
          { key: "proficiency", label: "Proficiency" },
        ]}
      />

      <Card className="px-4 py-4">
        <h2 className="text-sm font-semibold">Search guidance from your resume</h2>
        <p className="mt-0.5 mb-3 text-xs text-muted">Suggestions for finding jobs. They are not facts about you and are never put on an application.</p>
        {profile.search.concise_profile ? <p className="mb-3 text-sm">{profile.search.concise_profile}</p> : null}
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted">Alternative job titles</dt>
            <dd className="mt-1 space-y-1">
              {profile.search.alternative_titles.length === 0 ? <span className="text-muted">None suggested</span> : null}
              {profile.search.alternative_titles.map((t) => (
                <p key={t.title}>
                  {t.title} <span className="text-xs text-faint">({t.rationale})</span>
                </p>
              ))}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Experience level</dt>
            <dd className="mt-1 capitalize">{profile.search.experience_level}</dd>
            <dt className="mt-3 text-xs text-muted">Core keywords</dt>
            <dd className="mt-1">{profile.search.core_keywords.join(", ") || "None"}</dd>
            <dt className="mt-3 text-xs text-muted">Roles to avoid</dt>
            <dd className="mt-1">{profile.search.exclusion_criteria.join("; ") || "None"}</dd>
          </div>
        </dl>
      </Card>

      <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center gap-3 border-t border-border bg-bg px-1 py-3">
        <Button variant="primary" disabled={pending} onClick={() => run(() => saveProfile(clean(), true))}>
          {pending ? "Saving…" : confirmed ? "Save and re-confirm" : "Confirm profile"}
        </Button>
        <Button disabled={pending} onClick={() => run(() => saveProfile(clean(), false))}>
          Save without confirming
        </Button>
        <ActionMessage result={result} />
        {!confirmed ? <span className="text-xs text-muted">Job search and applications start only after you confirm.</span> : null}
      </div>
    </div>
  );
}
