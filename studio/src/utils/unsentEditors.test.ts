import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

// Each occurrence is intentional, including duplicate controls in alternate layouts.
// A new text surface must declare its owner or have an explicit non-composer reason.
const reasons = {
  draft: 'The editor declares its own unsent state',
  parent: 'A parent or shared controller declares the draft',
  search: 'Search, filtering or navigation only',
  rename: 'Inline title, label or rename with its own commit or cancel interaction',
  settings: 'Configuration, credentials, generation parameters or publishing metadata',
  edit: 'Direct project, asset or timeline edit with its own apply or save action',
  workflow: 'Scenario run data, persisted step or workflow record',
  import: 'File import, picker or asset replacement outside the send queue',
  control: 'Shared field primitive or keyboard proxy, owned by its consumer',
} as const;

const inventory = `
apps/DramaAdIntakePanel parent:file.fileInputRef parent:input.activeDraft.title parent:textarea.activeDraft.script parent:textarea.adaptationNote
apps/DramaAdStagePanel parent:input.castAdjustNote
apps/SchemaWorkflowAppMain parent:input.formTitle parent:input.formValues parent:textarea.formValues
components/AskAgentModal draft:textarea.value
components/editor/AnimationCardParts edit:FieldInput.props
components/editor/BlockParamsPanel edit:FieldInput.value
components/editor/EaseParamFields search:FieldInput.inputRef
components/editor/FileTreeNodes rename:input.value
components/editor/propertyPanelColor edit:FieldInput.cssDraft edit:FieldInput.draft edit:FieldInput.hexDraft
components/editor/propertyPanelColorGradingControls import:file.lutInputRef
components/editor/propertyPanelCommitField edit:FieldInput.draft
components/editor/propertyPanelFill import:file.fileInputRef
components/editor/propertyPanelFlatColorGradingSection import:file.lutInputRef
components/editor/propertyPanelFlatSliderReadout edit:FieldInput.text
components/editor/propertyPanelFlatTextSection edit:TextAreaField.value
components/editor/propertyPanelFont import:file.fontInputRef
components/editor/propertyPanelGradingNumberField edit:FieldInput.draft
components/editor/propertyPanelSections edit:FieldTextarea.draft edit:FieldTextarea.draft edit:TextAreaField.value
components/feedback/StudioFeedbackCard draft:input.comment
components/panels/SlideshowSubPanels edit:input.draft edit:input.hotspotLabel edit:input.newLabel edit:textarea.slide
components/panels/VariablesBindElement edit:input.idDraft
components/panels/VariablesDeclarationForm edit:FieldInput.draft edit:FieldInput.draft.defaultRaw edit:FieldInput.draft.description edit:FieldInput.draft.id edit:FieldInput.draft.label edit:FieldTextarea.draft.optionsRaw
components/panels/VariablesValueControls edit:FieldInput.draft
components/renders/PlatformExportPanel edit:textarea.notes
components/sidebar/AssetContextMenu rename:input.renameDraft
components/sidebar/AssetsTab import:file.fileInputRef
components/sidebar/InlineAssetRename rename:input.draft
components/sidebar/ManualImportResults import:file.element
components/sidebar/PromptPreviewModal draft:textarea.value
components/ui/FormField control:input.props control:textarea.props
components/ui/SearchInput search:input.ref
design/BrandKitPicker search:input.query
design/DesignProjectEditor rename:input.titleDraft rename:input.titleDraft draft:textarea.agentNote draft:textarea.codeDraft draft:textarea.commentText
design/DesignProjectList import:file.fileInputRef search:input.query rename:input.renaming.draft
design/scenes/DesignScenePage search:input.skillQuery draft:textarea.brief
motion/AccountSettings settings:input.tokenName
motion/AgentAutomationCard settings:input.newBatchTitle settings:input.newTriggerName settings:input.newTriggerTool settings:textarea.newBatchTopics
motion/AgentMcpTokensCard settings:input.label
motion/AgentRuntimeSettings settings:input.machineLabel settings:input.svcEndpoint settings:input.svcHeaderName settings:input.svcName
motion/AgentSettings settings:input.custom search:input.query search:input.query
motion/AppSidebar rename:input.draftTitle
motion/AssetBrowser search:Input.query import:file.uploadInputRef
motion/AssetComposer draft:textarea.promptRef draft:textarea.promptRef draft:textarea.promptRef
motion/AssetConversation draft:textarea.text
motion/AssetDetailWorkspace rename:Input.draft
motion/AssetGalleryToolbar search:Input.query
motion/AssetTaskHistory search:Input.query
motion/AssetsPage parent:file.referenceUpload import:file.replace parent:file.soundReferenceUpload import:file.upload
motion/AutoCaptionsPanel import:file.mediaInput import:file.subtitleInput
motion/BrandKitDetail edit:input.name edit:input.value
motion/BrandKitInspector import:file.filesInput import:file.folderInput edit:textarea.rule
motion/BrandKitPage search:Input.query edit:input.url
motion/CloudWorkspaceSearch search:input.input
motion/ConnectionDialog search:input.t
motion/EmbeddedAuthForm settings:input.email settings:input.name settings:input.otp settings:input.password
motion/ExploreYearEndArcadeHero draft:input.promptValue draft:input.promptValue
motion/FableModelHubView search:input.query
motion/FeedbackPopover draft:input.contact draft:input.sourceOther draft:textarea.message
motion/GalleryFilters search:input.value
motion/GenerationModelPickers search:Input.query
motion/GenerationParameters settings:Input.String
motion/HomeLanding draft:textarea.draft
motion/HomePromptBox draft:textarea.draft
motion/HomeTemplates search:input.query
motion/ManualTextPanel import:file.subtitleInput draft:textarea.text
motion/MediaGatewayContext import:file.importInput
motion/MediaGenerator settings:textarea.params draft:textarea.prompt
motion/MediaModelChoices search:input.query
motion/ModelCatalog search:input.query
motion/ModelEditor settings:input.draft settings:input.textValue settings:input.value settings:textarea.defaults
motion/ModelHub search:input.query draft:textarea.lightboxPrompt
motion/ModelSettings settings:TextField.baseUrl settings:TextField.baseUrl settings:TextField.label settings:TextField.label settings:input.apiKey search:input.query settings:input.value
motion/ModelShowcaseGallery draft:textarea.lightboxPrompt
motion/ModelSwitcher search:input.query
motion/MotionSessionFrame rename:input.title
motion/NanoBananaModelHubView search:input.aestheticQuery settings:input.brandTitle draft:textarea.lightboxPrompt
motion/ProjectArchives import:file.input rename:input.name search:input.query
motion/ProjectConversation draft:textarea.draft draft:textarea.draft
motion/ReviewCommentsPanel draft:textarea.text
motion/ReviewMarkupTools parent:input.draft.label
motion/SettingsCenter search:input.search
motion/SidebarSearch search:FieldInput.inputRef
motion/SkillsPage draft:input.parameters.style search:input.query draft:textarea.parameters.subject
motion/SoundComposer draft:textarea.draft.prompt
motion/SoundParameters settings:input.String settings:input.currentStr settings:input.customVoiceOpen settings:textarea.draft.advanced
motion/SoundStudioWorkspace search:input.browser.query
motion/TemplateLibraryDialog search:input.query
motion/TemplateSearchRecovery draft:file.filePicker draft:input.reference draft:textarea.mode
motion/TimelineCaptionActions import:file.musicInput
motion/TimelineMediaBar draft:input.prompt
motion/TranscriptEditor search:input.query edit:input.segment.speaker edit:textarea.segment.text
motion/TranscriptPanel import:file.fileInput import:file.subtitles
motion/TranscriptWorkflowBrief draft:input.value draft:textarea.value
motion/WebBrowser control:textarea.keyboard
motion/WorkspaceProject rename:input.displayedTitle
motion/WorkspaceSearchResults search:input.input
motion/WorkspaceSidebar search:FieldInput.query
motion/game/GameAssets3D search:input.query
motion/game/GameStudio search:input.query search:input.query draft:textarea.prompt
motion/game/MarketTrendBoardSection search:input.query
player/components/AutomationValueInput edit:input.text
player/components/EditModal draft:textarea.prompt
player/components/ShortcutsPanel search:input.jumpFrame
player/components/TimelineFxButton rename:input.label
scenario/AdsHeroComposer draft:file.heroPhotoInputRef draft:textarea.heroUrl
scenario/AdsTemplateRecreateDialog draft:file.productInputRef draft:textarea.promptText
scenario/AssetPoolPanel rename:FieldInput.renameDraft import:file.fileInputRef
scenario/IterationHistory workflow:FieldInput.noteDraft
scenario/ScenarioAgentModeView workflow:FieldInput.entry workflow:FieldInput.stringVal workflow:FieldTextarea.ideaValue workflow:FieldTextarea.stringVal
scenario/ScenarioHeader rename:FieldInput.draftTitle
scenario/ScenarioRunHistoryDialog search:FieldInput.query rename:FieldInput.renameDraft
scenario/ScenarioStudioView workflow:FieldInput.values workflow:FieldInput.values.reviewSourceUrl import:file.fileInput workflow:input.quickUrl workflow:textarea.pastedStoreRaw workflow:textarea.values.buyerReviews workflow:textarea.values.idea
scenario/StudioProductPicker workflow:FieldInput.draft.name workflow:FieldInput.draft.url workflow:FieldTextarea.draft.description import:file.fileInput
scenario/steps/BriefPromptComposer workflow:input.strVal
scenario/steps/BriefStep workflow:FieldInput.entry workflow:FieldInput.props workflow:FieldTextarea.props workflow:FieldTextarea.scriptText
scenario/steps/MediaStep workflow:FieldTextarea.prompt import:file.fileInputRef
scenario/steps/MotionPanel draft:FieldInput.title draft:FieldTextarea.requirements
scenario/steps/SocialPackStep workflow:FieldInput.hashtagInputs workflow:FieldInput.link workflow:FieldInput.post.title workflow:FieldTextarea.post.text
scenario/steps/StepCapabilityBar draft:FieldTextarea.quickPrompt
scenario/steps/WebPageStep workflow:FieldTextarea.pagePrompt
super-agent/AgentModelPicker search:input.search
super-agent/ArtifactBrowserPane search:input.addressDraft search:input.newTabQuery
super-agent/BrowserAnnotationOverlay draft:input.comment
super-agent/ComposerMentionMenu search:input.query
super-agent/ComposerPromptEditor parent:ContentEditable.ariaLabel
super-agent/ComposerSubmenu search:input.query
super-agent/ConversationSidebar rename:input.draftTitle search:input.query
super-agent/ConversationStream draft:file.folderInputRef draft:file.uploadInputRef rename:input.draftTitle
super-agent/ExecutionTimeline draft:input.openFeedback.note
super-agent/GameHeroPicker import:file.fileRef draft:input.prompt
super-agent/GameRemixPanel draft:input.subject
super-agent/GameStudioTopbar search:input.addressDraft
super-agent/GameThemeAiPicker draft:input.prompt
super-agent/ModeComposerControls parent:input.isWebClone parent:input.urlDraft settings:input.workdirDraft
super-agent/ModeResourceShowcase search:input.gameQuery search:input.value
super-agent/ModelCatalogView settings:input.draft
super-agent/ModelParameterPills settings:input.typeof settings:input.typeof
super-agent/MotionMediaPicker parent:file.input
super-agent/ResourcePickerDialog import:file.fileInputRef search:input.query
super-agent/SuperAgentWorkspace draft:textarea.feedbackNote
super-agent/gamePublish/PlatformStepControls settings:input.session.inputs
super-agent/gamePublish/WechatProgress import:file.fileRef import:file.fileRef settings:input.appid settings:input.appidInput settings:input.bannerUnitId settings:input.desc settings:input.interstitialUnitId settings:input.rewardedUnitId settings:input.version
`.trim();

const owners: Record<string, string> = {
  'apps/DramaAdIntakePanel': 'apps/useWorkflowAppWorkbench.ts',
  'apps/DramaAdStagePanel': 'apps/useWorkflowAppWorkbench.ts',
  'apps/SchemaWorkflowAppMain': 'apps/useWorkflowAppWorkbench.ts',
  'motion/AssetsPage': 'motion/AssetComposer.tsx',
  'super-agent/MotionMediaPicker': 'super-agent/ConversationStream.tsx',
  'motion/ReviewMarkupTools': 'motion/ReviewCommentsPanel.tsx',
  'super-agent/ComposerPromptEditor': 'super-agent/ConversationStream.tsx',
  'super-agent/ModeComposerControls': 'super-agent/ConversationStream.tsx',
};

const root = resolve(import.meta.dirname, '..');
const tags = new Set(['input', 'textarea', 'Input', 'FieldInput', 'FieldTextarea', 'TextAreaField', 'TextField', 'TextArea', 'Textarea', 'ContentEditable']);

function scan(file: string, code: string) {
  const fields: string[] = [];
  const calls = new Set<string>();
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.add(node.expression.text);
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText();
      const attr = (key: string) => node.attributes.properties.find((p): p is ts.JsxAttribute =>
        ts.isJsxAttribute(p) && p.name.getText() === key);
      const value = (key: string) => attr(key)?.initializer?.getText();
      const editable = attr('contentEditable') && !['PlainTextPlugin', 'RichTextPlugin'].includes(tag);
      const readOnly = attr('readOnly') && (!value('readOnly') || value('readOnly') === '{true}');
      const other = /^["'](checkbox|radio|range|color|hidden|number|button|submit|date|time|password)["']$/.test(value('type') ?? '');
      if ((tags.has(tag) || editable) && !readOnly && !other) {
        const binding = value('value') ?? value('ref') ?? value('aria-label') ?? '';
        const kind = /^["']file["']$/.test(value('type') ?? '') ? 'file' : tag;
        fields.push(kind + '.' + (binding.match(/[\w.]+/)?.[0] ?? 'props'));
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { fields, calls };
}

it('requires every Studio text and file editor to have a reviewed draft owner or exemption', () => {
  const expected: string[] = [];
  const guarded = new Set(['motion/assetInput.ts', 'motion/SoundStudioWorkspace.tsx']);
  for (const row of inventory.split('\n')) {
    const [file, ...entries] = row.split(' ');
    for (const entry of entries) {
      const [reason, field] = entry.split(':');
      expect(Object.hasOwn(reasons, reason), row).toBe(true);
      expected.push(file + ' ' + field);
      if (reason === 'draft') guarded.add(file + '.tsx');
      if (reason === 'parent') {
        expect(owners[file], row).toBeDefined();
        guarded.add(owners[file]);
      }
    }
  }
  const actual: string[] = [];
  for (const path of readdirSync(root, { recursive: true })) {
    const file = path.replaceAll('\\', '/');
    if (!/\.[jt]sx$/.test(file) || /\.(test|spec)\./.test(file)) continue;
    const code = readFileSync(resolve(root, path), 'utf8');
    if (!/contentEditable|<(?:input|textarea|FieldInput|FieldTextarea|Input|TextArea|Textarea|TextField|ContentEditable)\b|<TextAreaField\b/.test(code)) continue;
    for (const field of scan(file, code).fields) actual.push(file.replace(/\.[jt]sx$/, '') + ' ' + field);
  }
  expect(actual.sort()).toEqual(expected.sort());
  for (const file of guarded) {
    const { calls } = scan(file, readFileSync(resolve(root, file), 'utf8'));
    const hook = ['motion/AssetComposer.tsx', 'motion/SoundComposer.tsx'].includes(file) ? 'useAssetInput' : 'useUnsentDraft';
    expect(calls.has(hook), file).toBe(true);
  }
});
