//! The RPC table: one line per method, giving its params and result types. The macro builds
//! the request enum the daemon dispatches on and the TypeScript map (`RpcMethods`) the UI's
//! client is typed with, so neither side hand-writes request types.

use std::fmt::Write as _;

use serde::Deserialize;
use serde_json::Value;

use crate::api::{
    Ack, ActionRan, ActionRunParams, AffectsParams, AppInfo, ArtChangeParams, ArtCreateParams,
    ArtImageParams, BuildAgentParams, BuildApplied, BuildApplyParams, BuildGetParams,
    BuildHostSaveParams, BuildLog, BuildRunParams, BuildSwitchParams, BuildTargetCreateParams,
    BuildTargetParams, BuildTargetSaveParams, CardSaveParams, CharacterCreateParams,
    CharacterSaveParams, ChecksRunParams, ChecksState, CodeDirParams, CodeEntry, CodeFiles,
    ContentDoc, ContentFileParams, ContentPatchParams, ContentSee, DeviceActionParams,
    DeviceActionResult, DeviceConnectParams, DeviceLogsParams, DevicePairParams, DocSaveParams,
    DocsSearchParams, EditStepResult, Empty, FeatureAddParams, FeatureCommentParams,
    FeatureIdParams, FileParams, FileSaveParams, FileText, FsEntry, FsListParams, FsListing,
    FsMkdirParams, GenModelsParams, GenParams, GenProvider, GenResult, GoldenRemoveParams,
    HereSetParams, IntakeAddParams, IntakeCopyParams, IntakeGameParams, IntakeInstallParams,
    IntakePickParams, IntakeScanParams, IntakeStudyParams, IntakeTable, IntakeTableParams,
    ItemIdParams, KeySetParams, LicenceAcceptParams, LinkSendParams, LinkSent, LinkSessionParams,
    OpsApplyParams, OpsCallParams, PathParams, ProcParams, ProjectConfigParams, ProjectInitParams,
    ProjectInstallParams, ProjectRef, ProjectSummary, ProjectsState, ProposalParams, PtyIdParams,
    PtyOpenParams, PtyResizeParams, PtyTypeParams, ReleaseCreateParams, ReleaseIdParams,
    ReleaseUpdateParams, RepairParams, RepairResult, RoadmapPlanParams, SectionNewParams,
    SessionCommentParams, SessionContext, SessionIdParams, SessionReplyParams, SessionStartParams,
    SessionUndoParams, SettingsSetParams, ShowRenderParams, StudioDeleteParams,
    StudioDerivedParams, StudioEditApplyParams, StudioEditCreateParams, StudioEditParams,
    StudioEditUndoParams, StudioRecordSettingsParams, StudioRenameParams, StudioSaveReplayParams,
    TaskAccepted, TaskChecklistParams, TaskCommentParams, TaskCreateParams, TaskIdParams,
    TaskItemParams, TaskRunParams, TaskUnblockParams, TaskUpdateParams, ThumbsRenderParams,
    TickParams, TokenSetParams, ToolInfo, ToolLocateParams, ToolParams, ToolUpdate, UsesParams,
    WhereParams,
};
use crate::daemon::anim::{
    AnimBodySaveParams, AnimCreateParams, AnimFromArtParams, AnimIdParams, AnimMoveParams,
    AnimMoveSaveParams, AnimPartsAddParams, AnimPieceImageParams, AnimSceneSaveParams,
    CharacterUsage, CharacterUsageParams, DemoAddParams,
};
use crate::daemon::board::{
    BoardCardParams, BoardCopyParams, BoardItemParams, BoardMedia, BoardMediaParams,
    BoardMoveParams, BoardSendParams, BoardSent, BoardWriteParams,
};
use crate::daemon::configs::{ConfigKnobsForParams, ConfigPresetParams, KnobsFor};
use crate::daemon::design::{DesignBringParams, DesignStartParams};
use crate::daemon::economy::{
    EconomyChangeParams, EconomyFileParams, EconomyFiles, EconomyReference, EconomyWriteParams,
};
use crate::daemon::exports::{
    StudioExportCancelParams, StudioExportJobParams, StudioExportPlanParams,
    StudioExportStartParams, StudioExportTracksParams,
};
use crate::daemon::fetch::{
    AccountKindParams, AppleSignIn, AppleSignInParams, FetchAccounts, GoogleSignInParams,
};
use crate::daemon::picture::{
    AiMaker, PictureAddParams, PictureAiJobParams, PictureAiParams, PictureApplyParams,
    PictureBlobsParams, PictureCreateParams, PictureExportParams, PictureParams,
    PictureRenderParams, PictureRendered, PictureRenderedParams, PictureSaveParams,
    PictureUndoParams,
};
use crate::daemon::playable::{
    PlayableCreateParams, PlayablePackParams, PlayableParams, PlayableSaveParams,
};
use crate::daemon::publish::{
    AccountParams, AccountSetParams, PublishApplyParams, PublishConfirmParams, PublishRetryParams,
    PublishTargetParams,
};
use crate::daemon::recipes::{RecipeEffortParams, RecipeParams};
use crate::daemon::retention::{
    RetentionBotsParams, RetentionCalibrateParams, RetentionClearParams, RetentionModeParams,
    RetentionTestParams,
};
use crate::daemon::skins::{
    SkinChangeParams, SkinCreateParams, SkinCreated, SkinNoteParams, SkinPickParams,
    SkinReleaseParams, SkinStepParams, SkinUnpickParams,
};
use crate::daemon::stills::{StillsMade, StudioStillsDrawnParams, StudioStillsParams};
use crate::daemon::{Daemon, RpcResult};

macro_rules! rpc_table {
    ($( $method:literal => $handler:ident($params:ty) -> $result:ty; )*) => {
        /// A decoded RPC request.
        #[derive(Debug, Deserialize)]
        #[serde(tag = "method", content = "params")]
        #[allow(non_camel_case_types)]
        pub enum Request {
            $( #[serde(rename = $method)] $handler($params), )*
        }

        /// Methods only the user's own window may call: `POST /rpc` (the CLI, so agents) is
        /// refused them. Agents prepare; the user ships (doc 16).
        pub const UI_ONLY: &[&str] = &[
            "publish.apply",
            "publish.retry",
            "publish.confirm",
            "publish.account.set",
            "publish.account.remove",
            "accounts.google",
            "accounts.apple",
            "accounts.remove",
            "build.host.save",
            "tools.update",
            "session.remove",
            "retention.test",
            // Deciding a skin's steps, finishing it and adopting it are the user's (doc 28).
            "skin.approve",
            "skin.pick",
            "skin.decide",
            "skin.adopt",
            // Hand edits to game code (doc 25): agents edit code themselves.
            "code.edit",
            "code.rewrite",
            "code.save",
            // Which value wins over a hand-set one is the user's choice (doc 25 Part D).
            "hand.resolve",
            // Only the window draws pictures (for `mosim pic export`).
            "picture.rendered",
            // Saving or resetting Play's edits is the user's.
            "edits.save",
            "edits.reset",
        ];

        /// Every method name, for diagnostics.
        pub const METHODS: &[&str] = &[$($method),*];

        impl Daemon {
            /// Runs a decoded request and serializes its result.
            pub async fn dispatch(self: &std::sync::Arc<Self>, request: Request) -> RpcResult<Value> {
                match request {
                    $( Request::$handler(params) => {
                        let result: $result = self.$handler(params).await?;
                        Ok(serde_json::to_value(result).map_err(crate::daemon::internal)?)
                    } )*
                }
            }
        }

        /// TypeScript for `RpcMethods`: method → `{ params, result }`.
        #[must_use]
        pub fn typescript() -> String {
            use std::collections::BTreeMap;
            use ts_rs::{TS, TypeVisitor};

            /// Records every exported type reachable from a signature: itself, its generic
            /// arguments (`Vec<Usage>` → `Usage`) and their dependencies.
            struct Collect(Vec<(String, std::path::PathBuf)>);
            impl TypeVisitor for Collect {
                fn visit<T: TS + 'static + ?Sized>(&mut self) {
                    if let Some(path) = T::output_path() {
                        self.0.push((T::ident(), path));
                    }
                    T::visit_generics(self);
                }
            }
            fn reachable<T: TS + 'static>() -> Vec<(String, std::path::PathBuf)> {
                let mut c = Collect(Vec::new());
                c.visit::<T>();
                T::visit_dependencies(&mut c);
                c.0
            }

            // Type name → import path, for the names that appear in a signature.
            let mut imports: BTreeMap<String, String> = BTreeMap::new();
            let mut collect = |name: String, types: Vec<(String, std::path::PathBuf)>| {
                for (ts_name, path) in types {
                    let used = name
                        .split(|c: char| !c.is_alphanumeric() && c != '_')
                        .any(|word| word == ts_name);
                    if used {
                        let path = path.with_extension("").to_string_lossy().replace('\\', "/");
                        imports.insert(ts_name, path);
                    }
                }
            };
            $(
                collect(<$params as TS>::name(), reachable::<$params>());
                collect(<$result as TS>::name(), reachable::<$result>());
            )*
            let mut out = String::from("// This file was generated from crates/core/src/rpc.rs. Do not edit it by hand.\n");
            for (name, path) in &imports {
                let _ = writeln!(out, "import type {{ {name} }} from \"./{path}\";");
            }
            out.push_str("\n/** Every RPC method the core serves, with its params and result. */\nexport interface RpcMethods {\n");
            $(
                let _ = writeln!(
                    out,
                    "  \"{}\": {{ params: {}; result: {} }};",
                    $method,
                    <$params as TS>::name(),
                    <$result as TS>::name()
                );
            )*
            out.push_str("}\n\nexport type RpcMethod = keyof RpcMethods;\n");
            out
        }
    };
}

rpc_table! {
    "app.info" => app_info(Empty) -> AppInfo;
    "fs.list" => fs_list(FsListParams) -> FsListing;
    "fs.mkdir" => fs_mkdir(FsMkdirParams) -> FsEntry;
    "projects.forget" => projects_forget(PathParams) -> ProjectsState;
    "project.open" => project_open(PathParams) -> ProjectSummary;
    "project.init" => project_init(ProjectInitParams) -> ProjectSummary;
    "project.close" => project_close(ProjectRef) -> Ack;
    "project.config.save" => project_config_save(ProjectConfigParams) -> ProjectSummary;
    "project.install" => project_install(ProjectInstallParams) -> mosim_engine::install::InstallReport;
    "index.rebuild" => index_rebuild(ProjectRef) -> mosim_index::IndexStats;
    "index.where" => index_where(WhereParams) -> mosim_index::WhereResult;
    "index.uses" => index_uses(UsesParams) -> Vec<mosim_index::Usage>;
    "index.assets" => index_assets(ProjectRef) -> Vec<mosim_index::Asset>;
    "file.read" => file_read(FileParams) -> FileText;
    "code.files" => code_files(ProjectRef) -> CodeFiles;
    "code.dir" => code_dir(CodeDirParams) -> Vec<CodeEntry>;
    "code.save" => code_save(FileSaveParams) -> FileText;
    "doc.save" => doc_save(DocSaveParams) -> Ack;
    "docs.search" => docs_search(DocsSearchParams) -> Vec<mosim_engine::docs::DocHit>;
    "roadmap.plan" => roadmap_plan(RoadmapPlanParams) -> mosim_engine::sessions::SessionRecord;
    "roadmap.accept" => roadmap_accept(ProjectRef) -> mosim_engine::releases::Roadmap;
    "release.create" => release_create(ReleaseCreateParams) -> mosim_engine::releases::Release;
    "release.update" => release_update(ReleaseUpdateParams) -> mosim_engine::releases::Release;
    "release.plan" => release_plan(ReleaseIdParams) -> mosim_engine::sessions::SessionRecord;
    "release.build" => release_build(ReleaseIdParams) -> crate::daemon::pipeline::QueueState;
    "release.pause" => release_pause(ProjectRef) -> crate::daemon::pipeline::QueueState;
    "release.exit.tick" => release_exit_tick(TickParams) -> mosim_engine::releases::edit::TickOutcome;
    "release.ship" => release_ship(ReleaseIdParams) -> mosim_engine::releases::Release;
    "release.hotfix" => release_hotfix(ReleaseIdParams) -> mosim_engine::releases::Release;
    "release.feature.add" => release_feature_add(FeatureAddParams) -> mosim_engine::releases::Release;
    "release.feature.comment" => release_feature_comment(FeatureCommentParams) -> mosim_engine::releases::Release;
    "release.feature.build" => release_feature_build(FeatureIdParams) -> crate::daemon::pipeline::QueueState;
    "board.copy" => board_copy(BoardCopyParams) -> Vec<mosim_engine::board::Item>;
    "board.write" => board_write(BoardWriteParams) -> mosim_engine::board::Board;
    "board.delete" => board_delete(BoardItemParams) -> mosim_engine::board::Board;
    "board.move" => board_move(BoardMoveParams) -> Ack;
    "board.media" => board_media(BoardMediaParams) -> BoardMedia;
    "board.card" => board_card(BoardCardParams) -> mosim_engine::board::cards::CardView;
    "board.send" => board_send(BoardSendParams) -> BoardSent;
    "release.board.layout" => release_board_layout(ReleaseIdParams) -> mosim_engine::sessions::SessionRecord;
    "release.board.update" => release_board_update(ReleaseIdParams) -> mosim_engine::sessions::SessionRecord;
    "task.create" => task_create(TaskCreateParams) -> mosim_engine::releases::Task;
    "task.update" => task_update(TaskUpdateParams) -> mosim_engine::releases::Task;
    "task.tick" => task_tick(TickParams) -> mosim_engine::releases::edit::TickOutcome;
    "task.approve" => task_approve(TaskItemParams) -> mosim_engine::releases::Task;
    "task.checklist" => task_checklist(TaskChecklistParams) -> mosim_engine::releases::Task;
    "task.comment" => task_comment(TaskCommentParams) -> mosim_engine::releases::Task;
    "task.uncomment" => task_uncomment(TaskItemParams) -> mosim_engine::releases::Task;
    "task.unblock" => task_unblock(TaskUnblockParams) -> mosim_engine::releases::Task;
    "task.accept" => task_accept(TaskIdParams) -> TaskAccepted;
    "task.delete" => task_delete(TaskIdParams) -> Ack;
    "task.run" => task_run(TaskRunParams) -> mosim_engine::sessions::SessionRecord;
    "task.resume" => task_resume(TaskIdParams) -> Ack;
    "direction.card.save" => direction_card_save(CardSaveParams) -> mosim_engine::direction::DirectionCard;
    "direction.accept" => direction_accept(ProposalParams) -> mosim_engine::direction::Proposal;
    "direction.reject" => direction_reject(ProposalParams) -> mosim_engine::direction::Proposal;
    "direction.golden.remove" => direction_golden_remove(GoldenRemoveParams) -> Vec<mosim_engine::direction::Golden>;
    "kit.set" => kit_set(TokenSetParams) -> Value;
    "kit.affects" => kit_affects(AffectsParams) -> mosim_engine::kit::Affects;
    "checks.run" => checks_run(ChecksRunParams) -> ChecksState;
    "settings.get" => settings_get(Empty) -> mosim_engine::settings::Settings;
    "settings.set" => settings_set(SettingsSetParams) -> mosim_engine::settings::Settings;
    "link.send" => link_send(LinkSendParams) -> LinkSent;
    "here.set" => here_set(HereSetParams) -> Ack;
    "link.clear" => link_clear(LinkSessionParams) -> Ack;
    "content.get" => content_get(ContentFileParams) -> ContentDoc;
    "stage.content" => stage_content(ProjectRef) -> mosim_engine::stage::StageContent;
    "content.patch" => content_patch(ContentPatchParams) -> ContentDoc;
    "content.see" => content_see(ContentFileParams) -> ContentSee;
    "content.undo" => content_undo(ProjectRef) -> EditStepResult;
    "content.redo" => content_redo(ProjectRef) -> EditStepResult;
    "edits.save" => edits_save(ProjectRef) -> Ack;
    "edits.reset" => edits_reset(ProjectRef) -> crate::daemon::drafts::ResetResult;
    "code.site" => code_site(crate::daemon::code::CodeSiteParams) -> crate::daemon::code::CodeSiteResult;
    "code.edit" => code_edit(crate::daemon::code::CodeEditParams) -> crate::daemon::code::CodeEditResult;
    "code.behavior" => code_behavior(crate::daemon::code::CodeBehaviorParams) -> crate::daemon::code::CodeBehaviorResult;
    "trace.measure" => trace_measure(crate::daemon::code::TraceMeasureParams) -> Option<mosim_engine::releases::trace::TraceReport>;
    "code.rewrite" => code_rewrite(crate::daemon::code::CodeRewriteParams) -> crate::daemon::code::CodeRewriteResult;
    "hand.resolve" => hand_resolve(crate::daemon::hand::HandResolveParams) -> Ack;
    "art.create" => art_create(ArtCreateParams) -> mosim_engine::art::ArtRequest;
    "art.change" => art_change(ArtChangeParams) -> mosim_engine::sessions::SessionRecord;
    "art.image.delete" => art_image_delete(ArtImageParams) -> mosim_engine::art::ArtRequest;
    "art.sheets" => art_sheets(ProjectRef) -> Vec<mosim_engine::sheets::SheetView>;
    "character.create" => character_create(CharacterCreateParams) -> mosim_engine::characters::CharacterEntry;
    "character.save" => character_save(CharacterSaveParams) -> mosim_engine::characters::CharacterEntry;
    "character.register" => character_register(ItemIdParams) -> mosim_engine::characters::CharacterEntry;
    "character.unregister" => character_unregister(ItemIdParams) -> mosim_engine::characters::CharacterEntry;
    "character.usage" => character_usage(CharacterUsageParams) -> CharacterUsage;
    "character.delete" => character_delete(AnimIdParams) -> Ack;
    "anim.create" => anim_create(AnimCreateParams) -> mosim_engine::characters::CharacterEntry;
    "anim.fromArt" => anim_from_art(AnimFromArtParams) -> mosim_engine::characters::CharacterEntry;
    "anim.body.save" => anim_body_save(AnimBodySaveParams) -> mosim_engine::anim::AnimState;
    "anim.body.remesh" => anim_body_remesh(AnimBodySaveParams) -> Value;
    "anim.move.save" => anim_move_save(AnimMoveSaveParams) -> mosim_engine::anim::AnimState;
    "anim.move.delete" => anim_move_delete(AnimMoveParams) -> mosim_engine::anim::AnimState;
    "anim.parts.add" => anim_parts_add(AnimPartsAddParams) -> mosim_engine::anim::AnimState;
    "anim.scene.save" => anim_scene_save(AnimSceneSaveParams) -> mosim_engine::anim::AnimState;
    "anim.piece.image" => anim_piece_image(AnimPieceImageParams) -> String;
    "anim.library" => anim_library(Empty) -> mosim_engine::anim::Library;
    "anim.references" => anim_references(ProjectRef) -> Vec<mosim_engine::anim::ReferenceRig>;
    "demo.list" => demo_list(ProjectRef) -> Vec<mosim_engine::demos::Demo>;
    "demo.add" => demo_add(DemoAddParams) -> mosim_engine::characters::CharacterEntry;
    "studio.delete" => studio_delete(StudioDeleteParams) -> mosim_engine::studio::StudioProject;
    "studio.deleteWork" => studio_delete_work(ItemIdParams) -> Ack;
    "studio.recordSettings" => studio_record_settings(ProjectRef) -> mosim_engine::studio::RecordSettings;
    "studio.setRecordSettings" => studio_set_record_settings(StudioRecordSettingsParams) -> mosim_engine::studio::RecordSettings;
    "studio.saveReplay" => studio_save_replay(StudioSaveReplayParams) -> String;
    "studio.rename" => studio_rename(StudioRenameParams) -> String;
    "studio.formats" => studio_formats(Empty) -> Vec<mosim_engine::studio::formats::StudioFormat>;
    "playable.networks" => playable_networks(Empty) -> Vec<mosim_engine::studio::playable::networks::Network>;
    "playable.create" => playable_create(PlayableCreateParams) -> mosim_engine::studio::playable::PlayableState;
    "playable.open" => playable_open(PlayableParams) -> mosim_engine::studio::playable::PlayableState;
    "playable.save" => playable_save(PlayableSaveParams) -> mosim_engine::studio::playable::PlayableState;
    "playable.pack" => playable_pack(PlayablePackParams) -> mosim_engine::studio::playable::PackOutcome;
    "playable.delete" => playable_delete(PlayableParams) -> Ack;
    "picture.open" => picture_open(PictureParams) -> mosim_engine::picture::PicState;
    "picture.apply" => picture_apply(PictureApplyParams) -> mosim_engine::picture::PicState;
    "picture.undo" => picture_undo(PictureUndoParams) -> mosim_engine::picture::PicState;
    "picture.blobs" => picture_blobs(PictureBlobsParams) -> Vec<String>;
    "picture.save" => picture_save(PictureSaveParams) -> mosim_engine::picture::PicState;
    "picture.export" => picture_export(PictureExportParams) -> Vec<String>;
    "picture.formats" => picture_formats(Empty) -> Vec<mosim_engine::studio::formats::PictureFormat>;
    "picture.create" => picture_create(PictureCreateParams) -> mosim_engine::picture::PicState;
    "picture.add" => picture_add(PictureAddParams) -> mosim_engine::picture::PicState;
    "picture.ai" => picture_ai(PictureAiParams) -> mosim_engine::picture::AiJob;
    "picture.aiJob" => picture_ai_job(PictureAiJobParams) -> mosim_engine::picture::AiJob;
    "picture.aiMakers" => picture_ai_makers(Empty) -> Vec<AiMaker>;
    "picture.render" => picture_render(PictureRenderParams) -> PictureRendered;
    "picture.rendered" => picture_rendered(PictureRenderedParams) -> Ack;
    "studio.mediaIndex" => studio_media_index(FileParams) -> mosim_engine::studio::MediaIndexView;
    "studio.mediaAnalysis" => studio_media_analysis(FileParams) -> mosim_engine::studio::analysis::MediaAnalysis;
    "studio.derived" => studio_derived(StudioDerivedParams) -> mosim_engine::studio::analysis::DerivedView;
    "studio.edits" => studio_edits(ProjectRef) -> Vec<mosim_engine::studio::edit::EditSummary>;
    "studio.edit" => studio_edit(StudioEditParams) -> mosim_engine::studio::edit::EditState;
    "studio.editCreate" => studio_edit_create(StudioEditCreateParams) -> mosim_engine::studio::edit::EditState;
    "studio.editApply" => studio_edit_apply(StudioEditApplyParams) -> mosim_engine::studio::edit::EditState;
    "studio.editUndo" => studio_edit_undo(StudioEditUndoParams) -> mosim_engine::studio::edit::EditState;
    "studio.editDelete" => studio_edit_delete(StudioEditParams) -> Ack;
    "studio.editSource" => studio_edit_source(FileParams) -> mosim_engine::studio::edit::EditSource;
    "studio.exportPlan" => studio_export_plan(StudioExportPlanParams) -> mosim_engine::studio::export::ExportPlan;
    "studio.exports" => studio_exports(ProjectRef) -> Vec<mosim_engine::studio::export::ExportJob>;
    "studio.exportStart" => studio_export_start(StudioExportStartParams) -> Vec<mosim_engine::studio::export::ExportJob>;
    "studio.exportTracks" => studio_export_tracks(StudioExportTracksParams) -> Ack;
    "studio.exportFinish" => studio_export_finish(StudioExportJobParams) -> mosim_engine::studio::export::ExportJob;
    "studio.exportCancel" => studio_export_cancel(StudioExportCancelParams) -> Ack;
    "studio.stills" => studio_stills(StudioStillsParams) -> StillsMade;
    "studio.stillsDrawn" => studio_stills_drawn(StudioStillsDrawnParams) -> Ack;
    "studio.exportRemove" => studio_export_remove(StudioExportJobParams) -> Ack;
    "skin.inventory" => skin_inventory(ProjectRef) -> mosim_engine::skins::SkinInventory;
    "skin.seen" => skin_seen(ProjectRef) -> mosim_engine::skins::seen::GameSeen;
    "skin.change" => skin_change(SkinChangeParams) -> mosim_engine::skins::Skin;
    "skin.create" => skin_create(SkinCreateParams) -> SkinCreated;
    "skin.before" => skin_before(ItemIdParams) -> mosim_engine::skins::Skin;
    "skin.keep" => skin_keep(SkinStepParams) -> mosim_engine::skins::Skin;
    "skin.note" => skin_note(SkinNoteParams) -> mosim_engine::skins::Skin;
    "skin.decide" => skin_decide(SkinStepParams) -> mosim_engine::skins::Skin;
    "skin.pick" => skin_pick(SkinPickParams) -> mosim_engine::skins::Skin;
    "skin.unpick" => skin_unpick(SkinUnpickParams) -> mosim_engine::skins::Skin;
    "skin.approve" => skin_approve(ItemIdParams) -> mosim_engine::skins::Skin;
    "skin.release" => skin_release(SkinReleaseParams) -> mosim_engine::sessions::SessionRecord;
    "skin.check" => skin_check(ItemIdParams) -> Vec<mosim_engine::skins::SkinIssue>;
    "skin.adopt" => skin_adopt(ItemIdParams) -> mosim_engine::skins::Skin;
    "ui.thumbs.render" => ui_thumbs_render(ThumbsRenderParams) -> Ack;
    "ops.call" => ops_call(OpsCallParams) -> mosim_engine::run::CallResult;
    "ops.preview" => ops_preview(OpsCallParams) -> mosim_engine::run::ActionPreview;
    "ops.apply" => ops_apply(OpsApplyParams) -> mosim_engine::run::ActionLog;
    "ops.actions" => ops_actions(ProjectRef) -> Vec<mosim_engine::run::ActionLog>;
    "section.new" => section_new(SectionNewParams) -> Vec<String>;
    "session.start" => session_start(SessionStartParams) -> mosim_engine::sessions::SessionRecord;
    "session.reply" => session_reply(SessionReplyParams) -> mosim_engine::sessions::SessionRecord;
    "session.comment" => session_comment(SessionCommentParams) -> SessionContext;
    "session.resume" => session_resume(SessionIdParams) -> mosim_engine::sessions::SessionRecord;
    "session.stop" => session_stop(SessionIdParams) -> mosim_engine::sessions::SessionRecord;
    "session.undo" => session_undo(SessionUndoParams) -> Vec<String>;
    "session.view" => session_view(SessionIdParams) -> mosim_engine::sessions::transcript::SessionView;
    "session.terminal" => session_terminal(SessionIdParams) -> crate::daemon::pty::PtyInfo;
    "session.log" => session_log(SessionIdParams) -> String;
    "session.remove" => session_remove(SessionIdParams) -> Vec<String>;
    "cost.report" => cost_report(ProjectRef) -> mosim_engine::sessions::cost::CostReport;
    "gen.run" => gen_run(GenParams) -> GenResult;
    "gen.providers" => gen_providers(Empty) -> Vec<GenProvider>;
    "gen.models" => gen_models(GenModelsParams) -> Vec<crate::generate::GenModel>;
    "harness.list" => harness_list(Empty) -> Vec<mosim_engine::sessions::harness::HarnessInfo>;
    "proc.list" => proc_list(ProjectRef) -> Vec<crate::daemon::procs::ProcInfo>;
    "proc.start" => proc_start(ProcParams) -> Ack;
    "proc.stop" => proc_stop(ProcParams) -> Ack;
    "proc.restart" => proc_restart(ProcParams) -> Ack;
    "proc.free" => proc_free(ProcParams) -> Ack;
    "pty.open" => pty_open(PtyOpenParams) -> crate::daemon::pty::PtyInfo;
    "pty.resize" => pty_resize(PtyResizeParams) -> Ack;
    "pty.type" => pty_type(PtyTypeParams) -> Ack;
    "pty.close" => pty_close(PtyIdParams) -> Ack;
    "tools.detect" => tools_detect(Empty) -> Vec<ToolInfo>;
    "tools.updates" => tools_updates(Empty) -> Vec<ToolUpdate>;
    "tools.update" => tools_update(ToolParams) -> crate::daemon::pty::PtyInfo;
    "keys.state" => keys_state(Empty) -> crate::keys::KeysState;
    "keys.set" => keys_set(KeySetParams) -> crate::keys::KeysState;
    "devices.presets" => devices_presets(Empty) -> Vec<mosim_project::devices::Device>;
    "design.state" => design_state(ProjectRef) -> mosim_engine::design::DesignState;
    "design.start" => design_start(DesignStartParams) -> mosim_engine::design::DesignState;
    "design.bring" => design_bring(DesignBringParams) -> mosim_engine::sessions::SessionRecord;
    "recipe.open" => recipe_open(RecipeParams) -> mosim_engine::recipes::RecipeState;
    "recipe.effort" => recipe_effort(RecipeEffortParams) -> mosim_engine::recipes::RecipeInfo;
    "recipe.build" => recipe_build(RecipeParams) -> mosim_engine::sessions::SessionRecord;
    "intake.add" => intake_add(IntakeAddParams) -> Vec<mosim_intake::sources::Source>;
    "intake.scan" => intake_scan(IntakeScanParams) -> mosim_intake::IntakeState;
    "intake.study" => intake_study(IntakeStudyParams) -> mosim_intake::IntakeState;
    "intake.copy" => intake_copy(IntakeCopyParams) -> mosim_intake::IntakeState;
    "intake.table" => intake_table(IntakeTableParams) -> IntakeTable;
    "intake.game" => intake_game(IntakeGameParams) -> mosim_intake::study::GameDetail;
    "intake.pick" => intake_pick(IntakePickParams) -> mosim_intake::study::GameDetail;
    "intake.bring" => intake_bring(IntakeGameParams) -> mosim_intake::study::BringResult;
    "intake.forget" => intake_forget(IntakeGameParams) -> mosim_intake::IntakeState;
    "intake.install" => intake_install(IntakeInstallParams) -> mosim_intake::IntakeState;
    "fetch.ways" => fetch_ways(Empty) -> Vec<mosim_intake::fetch::WayInfo>;
    "fetch.check" => fetch_check(Empty) -> Vec<mosim_intake::fetch::WayInfo>;
    "accounts.state" => accounts_state(Empty) -> FetchAccounts;
    "accounts.google" => accounts_google(GoogleSignInParams) -> FetchAccounts;
    "accounts.apple" => accounts_apple(AppleSignInParams) -> AppleSignIn;
    "accounts.remove" => accounts_remove(AccountKindParams) -> FetchAccounts;
    "build.target.create" => build_target_create(BuildTargetCreateParams) -> mosim_build::Target;
    "build.target.save" => build_target_save(BuildTargetSaveParams) -> mosim_build::Target;
    "build.platform.switch" => build_platform_switch(BuildSwitchParams) -> mosim_build::active::ActiveBuild;
    "build.target.delete" => build_target_delete(BuildTargetParams) -> Ack;
    "build.run" => build_run(BuildRunParams) -> mosim_build::BuildRecord;
    "build.cancel" => build_cancel(ProjectRef) -> Ack;
    "build.get" => build_get(BuildGetParams) -> mosim_build::BuildRecord;
    "build.log" => build_log(BuildGetParams) -> BuildLog;
    "build.agent" => build_agent(BuildAgentParams) -> mosim_engine::sessions::SessionRecord;
    "build.apply" => build_apply(BuildApplyParams) -> BuildApplied;
    "build.host.save" => build_host_save(BuildHostSaveParams) -> Vec<mosim_build::remote::BuildHost>;
    "build.ci.write" => build_ci_write(ProjectRef) -> String;
    "publish.plan" => publish_plan(PublishTargetParams) -> mosim_build::publish::run::Plan;
    "publish.starter" => publish_starter(PublishTargetParams) -> mosim_build::publish::Pipeline;
    "publish.preview" => publish_preview(PublishTargetParams) -> mosim_build::publish::run::PublishRun;
    "publish.apply" => publish_apply(PublishApplyParams) -> mosim_build::publish::run::PublishRun;
    "publish.retry" => publish_retry(PublishRetryParams) -> mosim_build::publish::run::PublishRun;
    "publish.confirm" => publish_confirm(PublishConfirmParams) -> Ack;
    "publish.cancel" => publish_cancel(ProjectRef) -> Ack;
    "publish.account.set" => publish_account_set(AccountSetParams) -> Vec<mosim_build::publish::accounts::AccountInfo>;
    "publish.account.remove" => publish_account_remove(AccountParams) -> Vec<mosim_build::publish::accounts::AccountInfo>;
    "toolchain.install" => toolchain_install(ToolParams) -> crate::daemon::devices::ToolJob;
    "toolchain.cancel" => toolchain_cancel(Empty) -> Ack;
    "toolchain.licences" => toolchain_licences(Empty) -> Vec<mosim_build::toolchain::Licence>;
    "toolchain.accept" => toolchain_accept(LicenceAcceptParams) -> Vec<mosim_build::toolchain::Licence>;
    "toolchain.locate" => toolchain_locate(ToolLocateParams) -> Ack;
    "toolchain.forget" => toolchain_forget(ToolParams) -> Ack;
    "toolchain.repair" => toolchain_repair(RepairParams) -> RepairResult;
    "device.action" => device_action(DeviceActionParams) -> DeviceActionResult;
    "device.pair" => device_pair(DevicePairParams) -> Ack;
    "device.pair.qr" => device_pair_qr(Empty) -> crate::daemon::devices::Pairing;
    "device.pair.close" => device_pair_close(Empty) -> Ack;
    "device.connect" => device_connect(DeviceConnectParams) -> Ack;
    "device.logs" => device_logs(DeviceLogsParams) -> crate::daemon::devices::DeviceLogs;
    "economy.files" => economy_files(ProjectRef) -> EconomyFiles;
    "economy.reference" => economy_reference(EconomyFileParams) -> EconomyReference;
    "economy.write" => economy_write(EconomyWriteParams) -> Ack;
    "economy.change" => economy_change(EconomyChangeParams) -> Ack;
    "economy.detach" => economy_detach(EconomyFileParams) -> Ack;
    "config.preset" => config_preset(ConfigPresetParams) -> Ack;
    "config.knobsFor" => config_knobs_for(ConfigKnobsForParams) -> KnobsFor;
    "retention.clear" => retention_clear(RetentionClearParams) -> Ack;
    "retention.mode" => retention_mode(RetentionModeParams) -> Ack;
    "retention.bots" => retention_bots(RetentionBotsParams) -> mosim_engine::retention::bots::BotPlan;
    "retention.pull" => retention_pull(ProjectRef) -> mosim_engine::retention::real::RealSource;
    "retention.calibrate" => retention_calibrate(RetentionCalibrateParams) -> Ack;
    "retention.test" => retention_test(RetentionTestParams) -> Ack;
    "scenario.check" => scenario_check(crate::daemon::scenarios::ScenarioCheckParams) -> Ack;
    "scenario.approve" => scenario_approve(ItemIdParams) -> Ack;
    "show.render" => show_render(ShowRenderParams) -> mosim_engine::show::Shown;
    "action.run" => action_run(ActionRunParams) -> ActionRan;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Writes `rpc.ts` next to the ts-rs output. Named like ts-rs's tests so `gen:types` runs it.
    #[test]
    fn export_bindings_rpc_methods() {
        let ts = typescript();
        assert!(ts.contains("\"project.open\": { params: PathParams; result: ProjectSummary }"));
        if let Ok(dir) = std::env::var("TS_RS_EXPORT_DIR") {
            std::fs::write(std::path::Path::new(&dir).join("rpc.ts"), ts).unwrap();
        }
    }
}
