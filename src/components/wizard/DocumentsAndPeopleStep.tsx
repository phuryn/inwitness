"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { PdfPageCanvas } from "@/components/pdf/PdfPageCanvas";
import { useSharedPdfDocument } from "@/components/pdf/useSharedPdfDocument";
import { AppShell } from "@/components/shell/AppShell";
import { MemberLoading } from "@/components/shell/MemberLoading";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { Avatar, Banner, Card, CardHead, DocThumb } from "@/components/ui/Primitives";
import { joinNames, t } from "@/i18n";
import {
  useAgreementsRepository,
  useMemberRepository,
  type Agreement,
  type AgreementDocument,
  type AgreementSigner,
  type CopyRecipient,
  type DraftFieldInput,
  type DraftSignerInput,
  type Member,
  type SampleDocumentPreset,
  type SampleDocumentPresetId,
  type SignerColorSlot,
} from "@/lib/data";
import {
  defaultSigningOrder,
  getInitials,
  isOnlySelfSigning,
  isValidEmail,
  normalizeEmail,
  validateCopyRecipient,
} from "@/lib/domain/rules";
import { validatePrintableNameForPdf } from "@/lib/pdf/fit";
import { WizardHeader } from "./WizardHeader";
import { DeleteAgreementButton } from "@/components/agreements/DeleteAgreementButton";
import { FolderPicker, SavedFolder } from "@/components/library/FolderPicker";
import { saveInFolder, type Folder } from "@/lib/domain/library";

function toDraftSignerInput(signer: AgreementSigner): DraftSignerInput {
  return {
    id: signer.id,
    name: signer.name,
    email: signer.email,
    initials: signer.initials,
    colorSlot: signer.colorSlot,
    isOrgMember: signer.isOrgMember,
  };
}

function nextColorSlot(signers: AgreementSigner[]): SignerColorSlot {
  const used = new Set(signers.map((s) => s.colorSlot));
  for (const slot of [1, 2, 3, 4] as const) {
    if (!used.has(slot)) return slot;
  }
  return (((signers.length % 4) + 1) as SignerColorSlot);
}

function deriveTitleFromFileName(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function DocumentsAndPeopleStep({ folders, startingFolder, returnHref = "/agreements" }: {
  folders?: readonly Folder[]; startingFolder?: string | null; returnHref?: string;
} = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const memberRepo = useMemberRepository();
  const agreementsRepo = useAgreementsRepository();

  const draftIdParam = searchParams.get("draft");
  const isSelfModeParam = searchParams.get("mode") === "self";

  const [member, setMember] = useState<Member | null>(null);
  const [existingDraft, setExistingDraft] = useState<Agreement | null>(null);
  const [folderOverride, setFolderOverride] = useState<string | null>();
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const defaultFolder = existingDraft?.folderId ?? startingFolder ?? null;
  const folderId = saveInFolder(folderOverride, defaultFolder);
  const [loaded, setLoaded] = useState(false);
  const [workspaceResetNonce, setWorkspaceResetNonce] = useState(0);

  const [title, setTitle] = useState("");
  const [doc, setDoc] = useState<AgreementDocument | null>(null);
  const [signers, setSigners] = useState<AgreementSigner[]>([]);
  const [signInOrder, setSignInOrder] = useState(false);
  const [orderAnnouncement, setOrderAnnouncement] = useState("");
  const [copyRecipients, setCopyRecipients] = useState<CopyRecipient[]>([]);
  const [subject, setSubject] = useState("");
  const [subjectEdited, setSubjectEdited] = useState(false);
  const [message, setMessage] = useState("");

  // Add signer form
  const [newSignerName, setNewSignerName] = useState("");
  const [newSignerEmail, setNewSignerEmail] = useState("");
  const [signerError, setSignerError] = useState<string | null>(null);

  // Add copy recipient form
  const [newCopyEmail, setNewCopyEmail] = useState("");
  const [newCopyName, setNewCopyName] = useState("");
  const [copyFeedback, setCopyFeedback] = useState<{
    kind: "error" | "info";
    text: string;
  } | null>(null);

  // Document upload / preview state
  const [samplePresets, setSamplePresets] = useState<SampleDocumentPreset[]>(
    []
  );
  const [selectedPresetId, setSelectedPresetId] =
    useState<SampleDocumentPresetId | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldsClearedNotice, setFieldsClearedNotice] = useState(false);
  const [removedFields, setRemovedFields] = useState<
    (Pick<Agreement["fields"][number], "id" | "type" | "rect" | "label"> & { signerId?: string })[]
  >([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewPage, setPreviewPage] = useState(1);

  // Step validation
  const [titleError, setTitleError] = useState<string | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [signersListError, setSignersListError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadVersion = useRef(0);
  const workspaceVersion = useRef(0);
  const titleId = useId();
  const titleErrId = useId();
  const signerNameId = useId();
  const signerEmailId = useId();
  const signerErrId = useId();
  const copyEmailId = useId();
  const copyNameId = useId();
  const copyErrId = useId();
  const subjectId = useId();
  const messageId = useId();
  const docsHeadingId = useId();
  const signersHeadingId = useId();
  const orderHelpId = useId();
  const copiesHeadingId = useId();
  const msgHeadingId = useId();
  const planHeadingId = useId();

  useEffect(() => {
    let active = true;
    async function init() {
      const [{ member: currentMember }, presets] = await Promise.all([
        memberRepo.getCurrentMember(),
        agreementsRepo.listSampleDocuments
          ? agreementsRepo.listSampleDocuments()
          : Promise.resolve([]),
      ]);
      let draft: Agreement | null = null;
      // After an explicit workspace switch, ignore any stale ?draft= from the previous workspace.
      if (draftIdParam && workspaceResetNonce === 0) {
        draft = await agreementsRepo.getAgreement(draftIdParam);
      }
      if (!active) return;

      setMember(currentMember);
      setSamplePresets(presets);
      if (draft && draft.status === "draft") {
        setExistingDraft(draft);
        setTitle(draft.title);
        setDoc(draft.document);
        const matchingPreset = !draft.document.id.startsWith("doc-up-")
          ? presets.find(
              (p) =>
                p.fileName === draft.document.fileName &&
                p.pageCount === draft.document.pageCount &&
                p.fileSizeLabel === draft.document.fileSizeLabel
            )
          : undefined;
        setSelectedPresetId(matchingPreset?.presetId ?? null);
        setSigners(draft.signers);
        setSignInOrder(Boolean(draft.signInOrder));
        setCopyRecipients(draft.copyRecipients);
        setSubject(draft.subject);
        const generatedSubject = t("b2.defaultSubject", { name: currentMember.name, title: draft.title }).slice(0, 255);
        setSubjectEdited(Boolean(draft.subject) && (!draft.libraryDocumentId || draft.subject !== generatedSubject));
        setMessage(draft.message);
      } else {
        setExistingDraft(null);
        setSelectedPresetId(null);
        const selfSigner: AgreementSigner = {
          id: `sig-self-${currentMember.id}`,
          name: currentMember.name,
          email: currentMember.email,
          initials: currentMember.initials,
          colorSlot: 1,
          isOrgMember: true,
          status: "waiting",
        };
        setSigners(
          isSelfModeParam || currentMember.addSelfAsSignerByDefault
            ? [selfSigner]
            : []
        );
      }
      setLoaded(true);
    }
    void init().catch(() => {
      if (active) {
        setSaveError(t("auth.actionFailed"));
        setLoaded(true);
      }
    });
    return () => {
      active = false;
      uploadVersion.current += 1;
      workspaceVersion.current += 1;
    };
  }, [
    draftIdParam,
    isSelfModeParam,
    workspaceResetNonce,
    memberRepo,
    agreementsRepo,
  ]);

  const previewPdf = useSharedPdfDocument(
    previewOpen && doc ? doc.id : null,
    () => (doc ? agreementsRepo.getDocumentBytes(doc.id) : Promise.resolve(null))
  );

  function handleWorkspaceSwitched() {
    workspaceVersion.current += 1;
    uploadVersion.current += 1;
    setUploading(false);
    setSubmitting(false);
    setSaveError(null);
    setExistingDraft(null);
    setTitle("");
    setDoc(null);
    setSelectedPresetId(null);
    setCopyRecipients([]);
    setSignInOrder(false);
    setOrderAnnouncement("");
    setSubject("");
    setSubjectEdited(false);
    setMessage("");
    setNewSignerName("");
    setNewSignerEmail("");
    setNewCopyName("");
    setNewCopyEmail("");
    setSignerError(null);
    setCopyFeedback(null);
    setUploadError(null);
    setTitleError(null);
    setDocError(null);
    setSignersListError(null);
    setFieldsClearedNotice(false);
    setRemovedFields([]);
    setPreviewOpen(false);
    setLoaded(false);
    setWorkspaceResetNonce((n) => n + 1);
    if (draftIdParam) {
      router.replace("/agreements/new");
    }
  }

  function syncDefaultSubject(nextTitle: string, currentMember: Member | null) {
    if (!subjectEdited && currentMember && nextTitle.trim()) {
      setSubject(t("b2.defaultSubject", { name: currentMember.name, title: nextTitle.trim() }).slice(0, 255));
    }
  }

  function handleTitleChange(value: string) {
    setTitle(value);
    if (titleError) setTitleError(null);
    syncDefaultSubject(value, member);
  }

  async function applyDocumentReplacement(
    nextDoc: AgreementDocument | null,
    presetId: SampleDocumentPresetId | null = null
  ) {
    const previousId = doc?.id ?? existingDraft?.document.id ?? null;
    const changed = nextDoc?.id !== previousId;
    const version = workspaceVersion.current;

    const keepsFields = existingDraft?.copiedFromId || existingDraft?.sourceTemplateId;
    if (changed && existingDraft && keepsFields && nextDoc) {
      const saved = await agreementsRepo.updateDraft(existingDraft.id, { documentId: nextDoc.id }, existingDraft.revision);
      if (version !== workspaceVersion.current) return;
      const retained = new Set([...saved.fields, ...(saved.senderValues ?? [])].map(({ id }) => id));
      setRemovedFields([...existingDraft.fields, ...(existingDraft.senderValues ?? []).map((value) =>
        ({ ...value, type: "text" as const }))].filter(({ id }) => !retained.has(id)));
      setExistingDraft(saved);
    } else if (changed && existingDraft && !keepsFields && existingDraft.fields.length > 0) {
      const saved = await agreementsRepo.updateDraft(existingDraft.id, {
        ...(nextDoc ? { documentId: nextDoc.id } : {}),
        fields: [],
      }, existingDraft.revision);
      if (version !== workspaceVersion.current) return;
      setFieldsClearedNotice(true);
      setExistingDraft(saved);
    }
    setDoc(nextDoc);
    setSelectedPresetId(presetId);
  }

  async function handlePickSample(preset: SampleDocumentPreset) {
    if (!agreementsRepo.createSampleDocument) return;
    // Reselecting the sample document already attached is a no-op (keeps id and placed fields).
    if (doc && selectedPresetId === preset.presetId) {
      return;
    }
    setUploadError(null);
    setDocError(null);
    const createdDoc = await agreementsRepo.createSampleDocument(
      preset.presetId
    );
    await applyDocumentReplacement(createdDoc, preset.presetId);
    if (!title.trim()) {
      setTitle(preset.defaultTitle);
      syncDefaultSubject(preset.defaultTitle, member);
    }
  }

  async function handleFileSelected(file: File) {
    const version = ++uploadVersion.current;
    setUploadError(null);
    setDocError(null);
    setUploading(true);
    try {
      const uploadedDoc = await agreementsRepo.uploadDocument({
        fileName: file.name,
        file,
      });

      if (version !== uploadVersion.current) return;
      await applyDocumentReplacement(uploadedDoc, null);
      if (version !== uploadVersion.current) return;
      if (!title.trim()) {
        const derived = deriveTitleFromFileName(file.name);
        setTitle((current) => current || derived);
      }
    } catch (error) {
      if (version === uploadVersion.current) {
        setUploadError(error instanceof Error ? error.message : t("wizard.people.pdfReadError"));
      }
    } finally {
      if (version === uploadVersion.current) setUploading(false);
    }
  }

  const includesSelf = Boolean(
    member &&
      signers.some(
        (s) => normalizeEmail(s.email) === normalizeEmail(member.email)
      )
  );
  const onlySelf = Boolean(member && isOnlySelfSigning(signers, member.email));

  function moveSigner(fromId: string, targetIndex: number) {
    const from = signers.findIndex(({ id }) => id === fromId);
    if (from < 0 || targetIndex < 0 || targetIndex >= signers.length || from === targetIndex) return;
    const next = [...signers];
    const [signer] = next.splice(from, 1);
    next.splice(targetIndex, 0, signer);
    setSigners(next);
    setOrderAnnouncement(t("order.moved", { name: signer.name, position: targetIndex + 1, total: next.length }));
  }

  function handleRemoveSelf() {
    if (!member) return;
    setSigners((prev) =>
      prev.filter(
        (s) => normalizeEmail(s.email) !== normalizeEmail(member.email)
      )
    );
  }

  function handleAddSelfBack() {
    if (!member || includesSelf) return;
    setSignersListError(null);
    const selfSigner: AgreementSigner = {
      id: `sig-self-${member.id}`,
      name: member.name,
      email: member.email,
      initials: member.initials,
      colorSlot: nextColorSlot(signers),
      isOrgMember: true,
      status: "waiting",
    };
    setSigners((prev) => signInOrder ? [...prev, selfSigner] : [selfSigner, ...prev]);
    // Ensure self isn't also in copy recipients
    setCopyRecipients((prev) =>
      prev.filter(
        (c) => normalizeEmail(c.email) !== normalizeEmail(member.email)
      )
    );
  }

  function handleAddSigner(event: React.FormEvent) {
    event.preventDefault();
    const cleanName = newSignerName.trim();
    const cleanEmail = newSignerEmail.trim();

    if (!cleanName) {
      setSignerError(t("wizard.people.signerNameRequired"));
      return;
    }
    const nameCheck = validatePrintableNameForPdf(cleanName);
    if (!nameCheck.ok) {
      setSignerError(
        nameCheck.reason === "blank"
          ? t("wizard.people.signerNameRequired")
          : t("wizard.people.signerNameUnsupported")
      );
      return;
    }
    if (!cleanEmail) {
      setSignerError(t("wizard.people.signerEmailRequired"));
      return;
    }
    if (!isValidEmail(cleanEmail)) {
      setSignerError(t("wizard.people.signerEmailInvalid"));
      return;
    }
    const existing = signers.find(
      (s) => normalizeEmail(s.email) === normalizeEmail(cleanEmail)
    );
    if (existing) {
      setSignerError(
        t("wizard.people.signerDuplicate", { name: existing.name })
      );
      return;
    }

    const id = `sig-${Date.now()}-${signers.length + 1}`;
    const added: AgreementSigner = {
      id,
      name: cleanName,
      email: cleanEmail,
      initials: getInitials(cleanName, cleanEmail),
      colorSlot: nextColorSlot(signers),
      isOrgMember: Boolean(
        member && normalizeEmail(cleanEmail) === normalizeEmail(member.email)
      ),
      status: "waiting",
    };

    setSigners((prev) => {
      const last = prev.at(-1);
      return signInOrder && member && last && normalizeEmail(last.email) === normalizeEmail(member.email)
        ? [...prev.slice(0, -1), added, last] : [...prev, added];
    });
    // If this person was previously listed as a copy recipient, remove them from copies automatically.
    setCopyRecipients((prev) =>
      prev.filter(
        (c) => normalizeEmail(c.email) !== normalizeEmail(cleanEmail)
      )
    );
    setNewSignerName("");
    setNewSignerEmail("");
    setSignerError(null);
    setSignersListError(null);
  }

  function handleRemoveSigner(signerId: string) {
    setSigners((prev) => prev.filter((s) => s.id !== signerId));
  }

  function handleAddCopy(event: React.FormEvent) {
    event.preventDefault();
    const cleanEmail = newCopyEmail.trim();
    const cleanName = newCopyName.trim();

    const check = validateCopyRecipient(cleanEmail, signers, copyRecipients);
    if (!check.ok) {
      if (check.reason === "invalid_email") {
        setCopyFeedback({
          kind: "error",
          text: t("wizard.people.signerEmailInvalid"),
        });
      } else if (check.reason === "duplicate_signer") {
        setCopyFeedback({
          kind: "info",
          text: t("wizard.people.copyDuplicateSigner", {
            name: check.signer.name,
          }),
        });
      } else {
        setCopyFeedback({
          kind: "info",
          text: t("wizard.people.copyDuplicateCopy"),
        });
      }
      return;
    }

    setCopyRecipients((prev) => [
      ...prev,
      {
        id: `copy-${Date.now()}-${prev.length + 1}`,
        email: cleanEmail,
        name: cleanName || undefined,
        initials: getInitials(cleanName, cleanEmail),
      },
    ]);
    setNewCopyEmail("");
    setNewCopyName("");
    setCopyFeedback(null);
  }

  function handleRemoveCopy(copyId: string) {
    setCopyRecipients((prev) => prev.filter((c) => c.id !== copyId));
  }

  async function handleContinue(saveOnly = false) {
    if (submitting || uploading) return;
    let valid = true;
    if (!title.trim()) {
      setTitleError(t("wizard.people.titleRequired"));
      valid = false;
    }
    if (!doc) {
      setDocError(t("wizard.people.documentRequired"));
      valid = false;
    }
    if (!saveOnly && signers.length === 0) {
      setSignersListError(t("wizard.people.atLeastOneSigner"));
      valid = false;
    } else if (signers.some((s) => !validatePrintableNameForPdf(s.name).ok)) {
      setSignersListError(t("wizard.people.signerNameUnsupported"));
      valid = false;
    }
    if (!valid || !doc || !member) return;

    setSubmitting(true);
    setSaveError(null);
    const version = workspaceVersion.current;
    try {
      const effectiveSubject =
        subject.trim() ||
        t("b2.defaultSubject", { name: member.name, title: title.trim() }).slice(0, 255);
      const activeSignerIds = new Set(signers.map((s) => s.id));
      const draftSigners = signers.map(toDraftSignerInput);

      let draftId: string;
      const location = folderOverride !== undefined || startingFolder !== undefined ? { folderId } : {};
      if (existingDraft) {
        const docChanged = existingDraft.document.id !== doc.id;
        const nextFields: DraftFieldInput[] = docChanged
          ? []
          : existingDraft.fields
              .filter(
                (f) =>
                  activeSignerIds.has(f.signerId) &&
                  f.rect.page <= doc.pageCount
              )
              .map(({ id, type, label, signerId, required, rect }) => ({
                id,
                type,
                label,
                signerId,
                required,
                rect,
              }));
        await agreementsRepo.updateDraft(existingDraft.id, {
          title: title.trim(),
          documentId: doc.id,
          signers: draftSigners,
          signInOrder,
          copyRecipients,
          subject: effectiveSubject,
          message: message.trim(),
          fields: nextFields,
          ...location,
        }, existingDraft.revision);
        draftId = existingDraft.id;
      } else {
        const created = await agreementsRepo.createDraft({
          title: title.trim(),
          selfOnly: onlySelf,
          documentId: doc.id,
          signers: draftSigners,
          signInOrder,
          copyRecipients,
          subject: effectiveSubject,
          message: message.trim(),
          ...location,
        });
        draftId = created.id;
      }

      if (version === workspaceVersion.current) {
        router.push(saveOnly ? "/agreements?view=drafts" : `/agreements/new/fields?draft=${encodeURIComponent(draftId)}`);
      }
    } catch (error) {
      if (version === workspaceVersion.current) {
        setSaveError(error instanceof Error ? error.message : t("b2.draftSaveFailed"));
      }
    } finally {
      if (version === workspaceVersion.current) setSubmitting(false);
    }
  }

  const otherSigners = member
    ? signers.filter(
        (s) => normalizeEmail(s.email) !== normalizeEmail(member.email)
      )
    : signers;
  const otherNames = joinNames(otherSigners.map((s) => s.name));
  const copyNames = joinNames(copyRecipients.map((c) => c.name || c.email));

  return (
    <AppShell hideRail homeInNewTab onWorkspaceSwitched={handleWorkspaceSwitched}>
      <WizardHeader currentStep={1} onClose={() => router.push(returnHref)}
        draftAction={existingDraft && <DeleteAgreementButton agreement={existingDraft} returnHref={returnHref}
          disabled={submitting || uploading} />}
        saveDraft={folders ? { run: () => void handleContinue(true), busy: submitting || uploading || !loaded } : undefined} />
      {saveError ? <Banner tone="bad">{saveError}</Banner> : null}
      {existingDraft?.libraryDocumentId && doc?.id === existingDraft.document.id && <Banner icon="info" className="hb-gap-bottom"
        title={t("library.sendingCopy", { name: doc.originalFileName ?? doc.fileName })}>{t("library.copyHelp")}</Banner>}

      {!loaded ? <MemberLoading /> : (
        <>
          <div className="hb-cols-main">
            <div className="hb-stack">
              {/* Documents card */}
              <Card labelledBy={docsHeadingId}>
                <h2 className="hb-h2" id={docsHeadingId}>
                  {t("wizard.people.documentsHeading")}
                </h2>

                <div className="hb-field">
                  <label className="hb-label" htmlFor={titleId}>
                    {t("wizard.people.titleLabel")}
                  </label>
                  <input
                    id={titleId}
                    className="hb-input"
                    type="text"
                    placeholder={t("wizard.people.titlePlaceholder")}
                    value={title}
                    onChange={(event) => handleTitleChange(event.target.value)}
                    aria-invalid={titleError ? "true" : undefined}
                    aria-describedby={titleError ? titleErrId : undefined}
                  />
                  {titleError ? (
                    <p className="hb-error" id={titleErrId}>
                      <Icon name="alertCircle" size="sm" />
                      <span>{titleError}</span>
                    </p>
                  ) : null}
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.doc,.docx,application/pdf"
                  className="hb-sr"
                  aria-label={t("wizard.people.uploadButton")}
                  onChange={(event) => {
                    const selected = event.target.files?.[0];
                    if (selected) void handleFileSelected(selected);
                    event.target.value = "";
                  }}
                />

                {doc ? (
                  <div className="hb-filecard">
                    <DocThumb size="md" />
                    <span className="hb-who">
                      <span className="hb-strong">{doc.fileName}</span>
                      <span className="hb-meta">
                        {doc.pageCount === 1
                          ? t("wizard.people.fileMetaOne", {
                              size: doc.fileSizeLabel,
                            })
                          : t("wizard.people.fileMeta", {
                              pages: doc.pageCount,
                              size: doc.fileSizeLabel,
                            })}
                      </span>
                      {existingDraft?.libraryDocumentId && <span className="hb-meta">{t("library.fromLibrary")} · {t("library.fingerprintHelp")}</span>}
                    </span>
                    <span className="hb-row">
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setPreviewPage(1);
                          setPreviewOpen(true);
                        }}
                      >
                        <Icon name="eye" />
                        <span>{t("wizard.people.filePreview")}</span>
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Icon name="replace" />
                        <span>{t("wizard.people.fileReplace")}</span>
                      </Button>
                      <Button
                        variant="icon"
                        aria-label={t("wizard.people.fileRemoveAriaLabel")}
                        onClick={() => {
                          uploadVersion.current += 1;
                          setUploading(false);
                          void applyDocumentReplacement(null).catch(() => setUploadError(t("b2.draftSaveFailed")));
                        }}
                      >
                        <Icon name="close" />
                      </Button>
                    </span>
                  </div>
                ) : (
                  <div
                    className="hb-dropzone"
                    data-drag-active={dragActive ? "true" : undefined}
                    onDragOver={(event) => {
                      event.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDragActive(false);
                      const dropped = event.dataTransfer.files?.[0];
                      if (dropped) void handleFileSelected(dropped);
                    }}
                  >
                    <Icon name="upload" size="lg" />
                    <p className="hb-strong hb-ink">
                      {t("wizard.people.dropPrompt")}
                    </p>
                    <Button
                      variant="secondary"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Icon name="upload" />
                      <span>{t("wizard.people.uploadButton")}</span>
                    </Button>
                    <p className="hb-help">{t("b2.uploadHelp")}</p>
                  </div>
                )}

                {folders && <SavedFolder wizard folders={folders} folderId={folderId} onMove={() => setShowFolderPicker(true)} />}
                {folders && showFolderPicker && <FolderPicker folders={folders} folderId={folderId}
                  title={t("library.saveIn")} action={t("library.change")} onClose={() => setShowFolderPicker(false)}
                  onSave={setFolderOverride} />}

                {fieldsClearedNotice ? (
                  <Banner icon="info">
                    {t("wizard.people.fieldsClearedNotice")}
                  </Banner>
                ) : null}
                {removedFields.length > 0 && (
                  <Banner icon="info" title={t("closure.removedFields")}>
                    <ul className="hb-bullets">
                      {removedFields.map((field) => (
                        <li key={field.id}>{field.signerId ? t("closure.removedField", {
                          field: field.label ?? t(`editor.fieldType.${field.type}`),
                          name: signers.find(({ id }) => id === field.signerId)?.name
                            ?? existingDraft?.signers.find(({ id }) => id === field.signerId)?.name ?? "",
                          page: field.rect.page,
                        }) : t("templates.droppedItem", { label: field.label ?? t("templates.valueField"), page: field.rect.page })}</li>
                      ))}
                    </ul>
                  </Banner>
                )}

                {uploading ? <p className="hb-meta" role="status">{t("b2.uploading")}</p> : null}

                {uploadError ? (
                  <p className="hb-error" role="alert">
                    <Icon name="alertCircle" size="sm" />
                    <span>{uploadError}</span>
                  </p>
                ) : null}

                {docError ? (
                  <p className="hb-error">
                    <Icon name="alertCircle" size="sm" />
                    <span>{docError}</span>
                  </p>
                ) : null}

                {samplePresets.length > 0 ? (
                  <div className="hb-stack-sm">
                    <p className="hb-label">
                      {t("wizard.people.samplePickerLabel")}
                    </p>
                    <div className="hb-row">
                      {samplePresets.map((preset) => {
                        const isSelected = selectedPresetId === preset.presetId;
                        return (
                          <Button
                            key={preset.presetId}
                            variant="secondary"
                            aria-pressed={isSelected}
                            onClick={() => void handlePickSample(preset)}
                          >
                            <Icon
                              name={isSelected ? "check" : "file"}
                              size="sm"
                            />
                            <span>{t(preset.labelKey)}</span>
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </Card>

              {/* Signers card */}
              <Card labelledBy={signersHeadingId}>
                <CardHead>
                  <h2 className="hb-h2" id={signersHeadingId}>
                    {t("wizard.people.signersHeading")}
                  </h2>
                  <label className="hb-check hb-switch-row">
                    <input type="checkbox" className="hb-switch" role="switch" checked={signInOrder}
                      aria-labelledby={orderHelpId + "-label"}
                      aria-describedby={orderHelpId}
                      onChange={(event) => {
                        const enabled = event.target.checked;
                        setSignInOrder(enabled);
                        setOrderAnnouncement("");
                        if (enabled && member) setSigners((prev) => defaultSigningOrder(prev, member.email));
                      }} />
                    <span className="hb-check-text">
                      <span id={orderHelpId + "-label"}>{t("order.switch")}</span>
                      <span className="hb-help" id={orderHelpId}>{t(signInOrder ? "order.on" : "order.off")}</span>
                    </span>
                  </label>
                </CardHead>
                <span className="hb-sr" role="status">{orderAnnouncement}</span>

                {member && !includesSelf ? (
                  <div className="hb-youline">
                    <Icon name="user" size="sm" />
                    <span className="hb-meta">
                      {t("wizard.people.notSigningNote")}
                    </span>
                    <Button variant="secondary" onClick={handleAddSelfBack}>
                      {t("wizard.people.addMeBack")}
                    </Button>
                  </div>
                ) : null}

                {signers.length > 0 ? (
                  <ol className="hb-plist">
                    {signers.map((signer, index) => {
                      const isMe = Boolean(
                        member &&
                          normalizeEmail(signer.email) ===
                            normalizeEmail(member.email)
                      );
                      return (
                        <li key={signer.id} className={signInOrder ? "hb-srow hb-srow-ordered" : "hb-srow"}
                          data-order-signer={signInOrder ? signer.id : undefined}
                          onDragOver={signInOrder ? (event) => event.preventDefault() : undefined}
                          onDrop={signInOrder ? (event) => {
                            event.preventDefault();
                            moveSigner(event.dataTransfer.getData("application/x-inwitness-signer"), index);
                          } : undefined}>
                          {signInOrder && <span className="hb-signer-position">
                            <Button variant="icon" className="hb-reorder-handle" draggable
                              aria-label={t("order.move", { name: signer.name })}
                              onDragStart={(event) => {
                                event.dataTransfer.effectAllowed = "move";
                                event.dataTransfer.setData("application/x-inwitness-signer", signer.id);
                              }}
                              onPointerDown={(event) => {
                                if (event.pointerType === "touch") event.currentTarget.setPointerCapture(event.pointerId);
                              }}
                              onPointerUp={(event) => {
                                if (event.pointerType !== "touch") return;
                                const target = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-order-signer]");
                                moveSigner(signer.id, signers.findIndex(({ id }) => id === target?.getAttribute("data-order-signer")));
                              }}
                              onKeyDown={(event) => {
                                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                                event.preventDefault();
                                moveSigner(signer.id, index + (event.key === "ArrowUp" ? -1 : 1));
                              }}>
                              <Icon name="grip" size="sm" />
                            </Button>
                            <span className="hb-step-n" aria-label={t("order.position", { position: index + 1, total: signers.length })}>{index + 1}</span>
                          </span>}
                          <Avatar
                            initials={signer.initials}
                            signerSlot={signer.colorSlot}
                          />
                          <span className="hb-who">
                            <span className="hb-strong">
                              {signer.name}{" "}
                              {isMe ? (
                                <span className="hb-meta">
                                  {t("wizard.people.youTag")}
                                </span>
                              ) : null}
                            </span>
                            <span className="hb-meta hb-line">
                              {signer.email}
                            </span>
                            <span className="hb-help">
                              {signInOrder
                                ? index === 0 ? t("order.first") : t("order.after", { name: signers[index - 1].name })
                                : isMe
                                ? onlySelf
                                  ? t("wizard.people.selfNoteOnly")
                                  : t("wizard.people.selfNoteMulti")
                                : t("wizard.people.externalNote")}
                            </span>
                          </span>
                          <span className="hb-row-actions">
                            {isMe ? (
                              <Button
                                variant="secondary"
                                onClick={handleRemoveSelf}
                              >
                                {t("wizard.people.dontNeedToSign")}
                              </Button>
                            ) : (
                              <Button
                                variant="icon"
                                aria-label={t(
                                  "wizard.people.removePersonAriaLabel",
                                  { name: signer.name }
                                )}
                                onClick={() => handleRemoveSigner(signer.id)}
                              >
                                <Icon name="close" />
                              </Button>
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                ) : null}

                <form
                  className="hb-stack-sm"
                  onSubmit={handleAddSigner}
                  noValidate
                >
                  <div className="hb-add-grid">
                    <div className="hb-field">
                      <label className="hb-label" htmlFor={signerNameId}>
                        {t("wizard.people.addSignerNameLabel")}
                      </label>
                      <input
                        id={signerNameId}
                        className="hb-input"
                        type="text"
                        placeholder={t(
                          "wizard.people.addSignerNamePlaceholder"
                        )}
                        value={newSignerName}
                        onChange={(event) => {
                          setNewSignerName(event.target.value);
                          if (signerError) setSignerError(null);
                        }}
                      />
                    </div>
                    <div className="hb-field">
                      <label className="hb-label" htmlFor={signerEmailId}>
                        {t("wizard.people.addSignerEmailLabel")}
                      </label>
                      <input
                        id={signerEmailId}
                        className="hb-input"
                        type="email"
                        placeholder={t(
                          "wizard.people.addSignerEmailPlaceholder"
                        )}
                        value={newSignerEmail}
                        onChange={(event) => {
                          setNewSignerEmail(event.target.value);
                          if (signerError) setSignerError(null);
                        }}
                        aria-invalid={signerError ? "true" : undefined}
                        aria-describedby={signerError ? signerErrId : undefined}
                      />
                    </div>
                    <Button variant="secondary" type="submit">
                      <Icon name="plus" />
                      <span>{t("wizard.people.addSignerButton")}</span>
                    </Button>
                  </div>
                  {signerError ? (
                    <p className="hb-error" id={signerErrId}>
                      <Icon name="alertCircle" size="sm" />
                      <span>{signerError}</span>
                    </p>
                  ) : null}
                  {signersListError ? (
                    <p className="hb-error">
                      <Icon name="alertCircle" size="sm" />
                      <span>{signersListError}</span>
                    </p>
                  ) : null}
                </form>
              </Card>

              {/* Receive a signed copy card */}
              <Card labelledBy={copiesHeadingId}>
                <div className="hb-stack-xs">
                  <h2 className="hb-h2" id={copiesHeadingId}>
                    {t("wizard.people.copiesHeading")}
                  </h2>
                  <p className="hb-help">{t("wizard.people.copiesHelp")}</p>
                </div>

                {copyRecipients.length > 0 ? (
                  <ul className="hb-plist">
                    {copyRecipients.map((copy) => (
                      <li key={copy.id} className="hb-srow">
                        <Avatar initials={copy.initials} />
                        <span className="hb-who">
                          <span className="hb-strong">
                            {copy.name ?? copy.email}
                          </span>
                          {copy.name ? (
                            <span className="hb-meta hb-line">
                              {copy.email}
                            </span>
                          ) : null}
                        </span>
                        <span className="hb-row-actions">
                          <Button
                            variant="icon"
                            aria-label={t(
                              "wizard.people.removePersonAriaLabel",
                              { name: copy.name ?? copy.email }
                            )}
                            onClick={() => handleRemoveCopy(copy.id)}
                          >
                            <Icon name="close" />
                          </Button>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}

                <form
                  className="hb-stack-sm"
                  onSubmit={handleAddCopy}
                  noValidate
                >
                  <div className="hb-add-grid">
                    <div className="hb-field">
                      <label className="hb-label" htmlFor={copyEmailId}>
                        {t("wizard.people.addCopyEmailLabel")}
                      </label>
                      <input
                        id={copyEmailId}
                        className="hb-input"
                        type="email"
                        placeholder={t("wizard.people.addCopyEmailPlaceholder")}
                        value={newCopyEmail}
                        onChange={(event) => {
                          setNewCopyEmail(event.target.value);
                          if (copyFeedback) setCopyFeedback(null);
                        }}
                        aria-invalid={
                          copyFeedback?.kind === "error" ? "true" : undefined
                        }
                        aria-describedby={copyFeedback ? copyErrId : undefined}
                      />
                    </div>
                    <div className="hb-field">
                      <label className="hb-label" htmlFor={copyNameId}>
                        {t("wizard.people.addCopyNameLabel")}
                      </label>
                      <input
                        id={copyNameId}
                        className="hb-input"
                        type="text"
                        placeholder={t("wizard.people.addCopyNamePlaceholder")}
                        value={newCopyName}
                        onChange={(event) => setNewCopyName(event.target.value)}
                      />
                    </div>
                    <Button variant="secondary" type="submit">
                      <Icon name="plus" />
                      <span>{t("wizard.people.addCopyButton")}</span>
                    </Button>
                  </div>
                  {copyFeedback ? (
                    copyFeedback.kind === "error" ? (
                      <p className="hb-error" id={copyErrId} role="alert">
                        <Icon name="alertCircle" size="sm" />
                        <span>{copyFeedback.text}</span>
                      </p>
                    ) : (
                      <p className="hb-act" id={copyErrId}>
                        <Icon name="info" size="sm" />
                        <span>{copyFeedback.text}</span>
                      </p>
                    )
                  ) : null}
                </form>
              </Card>

              {/* Message card */}
              <Card labelledBy={msgHeadingId}>
                <h2 className="hb-h2" id={msgHeadingId}>
                  {t("wizard.people.messageHeading")}
                </h2>
                <div className="hb-field">
                  <label className="hb-label" htmlFor={subjectId}>
                    {t("wizard.people.subjectLabel")}
                  </label>
                  <input
                    id={subjectId}
                    className="hb-input"
                    type="text"
                    value={subject}
                    onChange={(event) => {
                      setSubject(event.target.value);
                      setSubjectEdited(true);
                    }}
                  />
                </div>
                <div className="hb-field">
                  <label className="hb-label" htmlFor={messageId}>
                    {t("wizard.people.messageLabel")}
                  </label>
                  <textarea
                    id={messageId}
                    className="hb-input"
                    rows={3}
                    placeholder={t("wizard.people.messagePlaceholder")}
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                  />
                  {member ? (
                    <p className="hb-help">
                      {t("wizard.people.messageHelp", { email: member.email })}
                    </p>
                  ) : null}
                </div>
              </Card>
            </div>

            {/* Right sidebar: When you send */}
            <aside className="hb-card" aria-labelledby={planHeadingId}>
              <h2 className="hb-h2" id={planHeadingId}>
                {t("wizard.people.planHeading")}
              </h2>

              {signers.length === 0 ? (
                <p className="hb-meta">{t("wizard.people.planNoSigners")}</p>
              ) : (
                <ul className="hb-sendplan">
                  {signInOrder ? (
                    <li>
                      <Icon name="send" size="sm" />
                      <span>{t("order.firstEmail", { name: signers[0].name })}</span>
                    </li>
                  ) : onlySelf ? (
                    <li>
                      <Icon name="pen" size="sm" />
                      <span>{t("wizard.people.planSelfOnly")}</span>
                    </li>
                  ) : (
                    <>
                      {otherSigners.length > 0 ? (
                        <li>
                          <Icon name="send" size="sm" />
                          <span>
                            {otherSigners.length === 1
                              ? t("wizard.people.planOthersEmailOne", {
                                  name: otherNames,
                                })
                              : t("wizard.people.planOthersEmailMany", {
                                  names: otherNames,
                                })}
                          </span>
                        </li>
                      ) : null}
                      {includesSelf ? (
                        <li>
                          <Icon name="pen" size="sm" />
                          <span>{t("wizard.people.planYouAlso")}</span>
                        </li>
                      ) : null}
                    </>
                  )}
                  <li>
                    <Icon name="mail" size="sm" />
                    <span>
                      {copyRecipients.length > 0
                        ? onlySelf
                          ? copyRecipients.length === 1
                            ? t("wizard.people.planCopiesSelfOnlyOne", {
                                copies: copyNames,
                              })
                            : t("wizard.people.planCopiesSelfOnlyMany", {
                                copies: copyNames,
                              })
                          : copyRecipients.length === 1
                            ? t("wizard.people.planCopiesWithOthersOne", {
                                copies: copyNames,
                              })
                            : t("wizard.people.planCopiesWithOthersMany", {
                                copies: copyNames,
                              })
                        : t("wizard.people.planAllSignersGetCopy")}
                    </span>
                  </li>
                </ul>
              )}
            </aside>
          </div>

          <div className="hb-foot">
            <ButtonLink href={returnHref} variant="secondary">
              {t("common.cancel")}
            </ButtonLink>
            <div className="hb-foot-end">
              <Button
                variant="primary"
                disabled={submitting || uploading}
                onClick={() => void handleContinue()}
              >
                <span>{t("wizard.people.nextFields")}</span>
                <Icon name="arrowRight" />
              </Button>
            </div>
          </div>

          <Dialog
            open={previewOpen}
            onClose={() => setPreviewOpen(false)}
            title={
              doc
                ? `${t("wizard.people.previewTitle")} — ${doc.fileName}`
                : t("wizard.people.previewTitle")
            }
            footer={
              doc && doc.pageCount > 1 ? (
                <div className="hb-pager">
                  <Button
                    variant="secondary"
                    aria-label={t("pdf.prevPage")}
                    disabled={previewPage <= 1}
                    onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                  >
                    <Icon name="arrowLeft" />
                    <span className="hb-pager-text">{t("pdf.prevPage")}</span>
                  </Button>
                  <span className="hb-meta hb-token">
                    {t("pdf.pageOfTotal", {
                      page: previewPage,
                      total: doc.pageCount,
                    })}
                  </span>
                  <Button
                    variant="secondary"
                    aria-label={t("pdf.nextPage")}
                    disabled={previewPage >= doc.pageCount}
                    onClick={() =>
                      setPreviewPage((p) => Math.min(doc.pageCount, p + 1))
                    }
                  >
                    <span className="hb-pager-text">{t("pdf.nextPage")}</span>
                    <Icon name="arrowRight" />
                  </Button>
                </div>
              ) : (
                <Button
                  variant="secondary"
                  onClick={() => setPreviewOpen(false)}
                >
                  {t("common.close")}
                </Button>
              )
            }
          >
            {doc && previewOpen ? (
              <div className="hb-pdf-stage">
                <div className="hb-pdf-page-box">
                  <PdfPageCanvas
                    pdfDoc={previewPdf.doc}
                    docStatus={previewPdf.status}
                    docError={previewPdf.error}
                    pageNumber={previewPage}
                    lazy={false}
                  />
                </div>
              </div>
            ) : null}
          </Dialog>
        </>
      )}
    </AppShell>
  );
}
