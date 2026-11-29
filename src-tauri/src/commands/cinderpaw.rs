//! Commands that talk to the Cinderpaw Agent sidecar: chat relay, RSI/governance
//! surfaces, dream cycle, code-patch and LoRA review queues, fractal ops.

use crate::*;
use serde::{Deserialize, Serialize};
use tauri::State;

/// Controls-panel inference overrides forwarded verbatim to the sidecar,
/// which validates and clamps them. Both fields optional so the frontend can
/// send only what the user changed.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct CinderpawInferParams {
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
    /// The Effort control on a cloud model ("auto", "low", "medium", "high").
    pub effort: Option<String>,
}

/// Is the sidecar ready right now?
///
/// The companion to `cinderpaw://agent-ready`, and the reason the banner used
/// to stay on screen forever: an event reaches only whoever is already
/// listening. The sidecar announces itself about eleven seconds in, and in a
/// cold start the webview can still be mounting — so the one announcement went
/// out to nobody and the frontend waited for a second that never came.
///
/// Asking is also what makes a reloaded window correct, which the event alone
/// never could.
#[tauri::command]
#[specta::specta]
pub(crate) fn agent_is_ready(state: State<'_, AppState>) -> bool {
    state.runtime.agent_ready.load(std::sync::atomic::Ordering::SeqCst)
}

/// Send a message to the Cinderpaw Agent sidecar. Returns the message ID that
/// will appear in the corresponding `cinderpaw://agent-output` chunk/done events.
///
/// `surface` says where the answer will be consumed — `"voice"` when it is going
/// to be spoken aloud, `"text"` for the normal composer. The sidecar turns it into
/// a per-turn surface brief, the same mechanism connectors use for "narrow column,
/// no tables", so a call gets an answer someone can listen to instead of the
/// desktop's full markdown read out loud.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_send_message(
    state: State<'_, AppState>,
    content: String,
    session_id: String,
    images: Option<Vec<String>>,
    infer_params: Option<CinderpawInferParams>,
    surface: Option<String>,
    bare: Option<bool>,
    request_id: Option<String>,
    replace_from: Option<String>,
    voice: Option<serde_json::Value>,
) -> Result<String, String> {
    let id = request_id.and_then(|value| uuid::Uuid::parse_str(&value).ok()).unwrap_or_else(uuid::Uuid::new_v4).to_string();

    // Send a metadata-only roster of installed skills (id, name, description,
    // version, tags) on every message. The agent sidecar renders this as a
    // short "skill menu" in the system prompt, then loads the full SKILL.md
    // body on demand via the `read_skill` tool. Built per-send so the roster
    // always reflects the current install state — failures here are logged
    // and the message is sent without the roster.
    let skills_context: Vec<skills::SkillMeta> = skills::local_list()
        .unwrap_or_default()
        .into_iter()
        // Only ship local-installed skills to the agent — remote/community
        // entries have no content on disk to load and would just bloat the
        // menu. The frontend has its own UI for those.
        .filter(|m| matches!(m.source_provider, skills::SourceProvider::Local))
        .collect();

    let mut payload = serde_json::json!({
        "type": "message",
        "id": &id,
        "content": content,
        "sessionId": session_id,
    });
    if session_id.starts_with("cowork:") {
        if let Some(target) = replace_from {
            payload["replaceFrom"] = serde_json::Value::String(target);
        }
        if let Some(recording) = voice {
            payload["voice"] = recording;
        }
    }
    // Image attachments (data URLs) ride along so the sidecar can hand
    // real pixels to vision-capable models.
    if let Some(imgs) = images.filter(|v| !v.is_empty()) {
        payload["images"] = serde_json::json!(imgs);
    }
    if !skills_context.is_empty() {
        payload["skillsContext"] = serde_json::to_value(&skills_context)
            .map_err(|e| format!("failed to serialize skills context: {e}"))?;
    }
    // Only forwarded when the host actually declared one: an absent field leaves
    // whatever brief the session already had, which is what connectors rely on.
    if let Some(s) = surface.as_deref().filter(|s| *s == "voice" || *s == "text") {
        payload["surface"] = serde_json::json!(s);
    }
    // The built-in browser, when a page is on screen. Read here rather than
    // declared by the frontend: the host owns the browser, and a message sent
    // from the chat bubble inside the browser must carry it too. The sidecar
    // turns it into a per-turn brief that points the agent at the `browser`
    // tool instead of web_search on a page the person is already looking at.
    cinderpaw_core::api::person_asked();
    if let Some((url, title)) = crate::browser::visible_page() {
        payload["browserPage"] = serde_json::json!({ "url": url, "title": title });
    }
    // Controls-panel overrides (temperature / max tokens). The sidecar's
    // agent loop validates and clamps them; here they just ride along.
    if let Some(p) = infer_params {
        payload["inferParams"] = serde_json::json!({
            "temperature": p.temperature,
            "max_tokens": p.max_tokens,
            "effort": p.effort,
        });
    }
    // Dev-only "Bare model": the sidecar answers with the model alone, no
    // Cinderpaw prompt, tools or memory (CinderpawAgent/src/core/bare-turn.ts).
    // Only a debug build's composer sends it.
    if bare == Some(true) {
        payload["bare"] = serde_json::json!(true);
    }
    let msg = payload.to_string();

    // Extract the sender without holding the lock across the await.
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(id)
}

/// Returns true when the Cinderpaw Agent sidecar is running and ready to receive messages.
#[tauri::command]
#[specta::specta]
pub(crate) fn cinderpaw_agent_status(state: State<'_, AppState>) -> bool {
    state.cinderpaw_agent_tx.lock().is_some()
}

/// Abort the Cinderpaw Agent's in-flight generation for `session_id` (or all
/// sessions when None). Forwards a `stop` message to the sidecar, whose
/// AgentLoop aborts the inference fetch and any running tool, then emits a
/// `done` event with `stopped: true` for each interrupted message.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_stop_generation(
    state: State<'_, AppState>,
    session_id: Option<String>,
    stop_request_id: Option<String>,
) -> Result<(), String> {
    let mut payload = serde_json::json!({ "type": "stop" });
    if let Some(id) = stop_request_id {
        payload["stopRequestId"] = serde_json::Value::String(id);
    }
    if let Some(sid) = session_id {
        payload["sessionId"] = serde_json::Value::String(sid);
    }
    let msg = payload.to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Add to the turn running for `session_id` (steering): the engine gives it to
/// the model at its next step and answers `steer_ack`; when no turn is running
/// the ack says so and the window sends it as an ordinary message instead.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_steer(
    state: State<'_, AppState>,
    session_id: String,
    content: String,
) -> Result<(), String> {
    let msg = serde_json::json!({ "type": "steer", "sessionId": session_id, "content": content }).to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Record the user's thumbs 👍/👎 on an assistant message. Fire-and-forget:
/// forwards a `feedback` line to the sidecar, which writes one audit row —
/// the wired source of the §2.10 `acceptance` personal-fitness signal that
/// feeds LoRA adaptation. `value` is "up" or "down".
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_submit_feedback(
    state: State<'_, AppState>,
    session_id: String,
    message_id: String,
    value: String,
) -> Result<(), String> {
    let msg = serde_json::json!({
        "type": "feedback",
        "sessionId": session_id,
        "feedbackMessageId": message_id,
        "feedbackValue": value,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// PROVISIONAL (temporary Settings button): ask the sidecar to run the Fractal
/// Memory Search benchmark gate against the live RAPTOR tree. The sidecar runs
/// it off the hot path and emits a `fractal_bench_result` line (verdict +
/// recall/latency numbers) which Rust forwards over `cinderpaw://agent-output`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_run_fractal_benchmark(state: State<'_, AppState>) -> Result<(), String> {
    let msg = serde_json::json!({ "type": "fractal_benchmark" }).to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Faza 6 (L6) Meta Evolution: drive the sidecar's MetaGenome engine.
/// Fire-and-forget like the other RSI commands — the sidecar replies with one
/// `meta_result` line forwarded over `cinderpaw://agent-output`.
/// `proposal` / `approve` / `deny` are the chat card; approve and deny name
/// the card they answer in `proposal_id`, so an out-of-date card changes nothing.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_meta(
    state: State<'_, AppState>,
    op: String,
    proposal_id: Option<String>,
) -> Result<(), String> {
    let msg = meta_message(&op, proposal_id.as_deref())?;
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// The sidecar line for one meta op, or why it is refused.
fn meta_message(op: &str, proposal_id: Option<&str>) -> Result<String, String> {
    match op {
        "status" | "evolve" | "rollback" | "history" | "proposal" => {
            Ok(serde_json::json!({ "type": format!("meta_{op}") }).to_string())
        }
        "approve" | "deny" => {
            let id = proposal_id
                .filter(|id| !id.trim().is_empty())
                .ok_or_else(|| format!("meta {op} needs the id of the card it answers"))?;
            Ok(serde_json::json!({ "type": format!("meta_{op}"), "id": id }).to_string())
        }
        _ => Err(format!("invalid meta op '{op}'")),
    }
}

/// Slice A6 (L5 Governance) — drive the sidecar's GovernanceLifecycle from
/// the desktop Governance card. Fire-and-forget like `cinderpaw_meta`; the
/// sidecar replies with one `governance_result` line over
/// `cinderpaw://agent-output`. Only the ops the card needs are exposed — the
/// full set lives in the gateway API + `cinderpaw governance` CLI. Approve
/// deliberately omits `documentHash`: the sidecar computes it from the
/// stored proposal (A5 convenience path).
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_governance(
    state: State<'_, AppState>,
    op: String,
    policy_id: Option<String>,
    reason: Option<String>,
) -> Result<(), String> {
    if !matches!(op.as_str(), "status" | "verify" | "approve" | "reject") {
        return Err(format!("invalid governance op '{op}'"));
    }
    let mut msg = serde_json::json!({ "type": format!("governance_{op}") });
    if let Some(id) = policy_id {
        msg["policyId"] = serde_json::Value::String(id);
    }
    if let Some(r) = reason {
        msg["reason"] = serde_json::Value::String(r);
    }
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg.to_string()).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Phase B (L4 Architecture Evolution) — drive the sidecar's module
/// lifecycle from the desktop Architecture card. Fire-and-forget like
/// `cinderpaw_governance`; the sidecar replies with one `modules_result` line
/// over `cinderpaw://agent-output`. Only the card's ops are exposed (list /
/// approve / reject / demote) — `evaluate` lives in the gateway API + CLI
/// (it monopolises the model for minutes; not a card button).
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_modules(
    state: State<'_, AppState>,
    op: String,
    module_id: Option<String>,
    seam: Option<String>,
    note: Option<String>,
) -> Result<(), String> {
    let msg_type = match op.as_str() {
        "list" => "modules_list",
        "approve" | "reject" | "demote" => "module_resolve",
        _ => return Err(format!("invalid modules op '{op}'")),
    };
    let mut msg = serde_json::json!({ "type": msg_type });
    if msg_type == "module_resolve" {
        msg["moduleAction"] = serde_json::Value::String(op);
    }
    if let Some(id) = module_id {
        msg["moduleId"] = serde_json::Value::String(id);
    }
    if let Some(s) = seam {
        msg["seam"] = serde_json::Value::String(s);
    }
    if let Some(n) = note {
        msg["note"] = serde_json::Value::String(n);
    }
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg.to_string()).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// BRSI §2.8 `user` Wake trigger: ask the sidecar's Dream Cycle to run one
/// evolutionary episode now, bypassing the idle/cooldown gate. Fire-and-forget
/// like the benchmark command — the sidecar's scheduler launches on its next
/// tick and emits the usual `dream_cycle` "started"/"ended" events.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_dream_now(state: State<'_, AppState>) -> Result<(), String> {
    let msg = serde_json::json!({ "type": "rsi_dream_now" }).to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Faza 2 Slice 5 — approval gate: ask the sidecar for the pending code-patch
/// queue. Fire-and-forget; the sidecar replies with one `code_patches` line
/// (full queue + first-10 window state) forwarded over `cinderpaw://agent-output`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_code_patches_list(state: State<'_, AppState>) -> Result<(), String> {
    let msg = serde_json::json!({ "type": "rsi_code_patches_list" }).to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// The memory page's Forget: drop one fact (a graph edge) from what the agent
/// knows. The sidecar owns the graph in memory and rewrites the file, so the
/// edit has to go through it; writing the JSON here would be overwritten by
/// its next save.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_memory_forget(
    state: State<'_, AppState>,
    from: String,
    to: String,
    relation: String,
) -> Result<(), String> {
    let msg = serde_json::json!({
        "type": "memory_forget",
        "forget": { "from": from, "to": to, "relation": relation },
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "Cinderpaw's agent is not running, so nothing was forgotten. Try again in a moment.".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Observational memory: list the user card and the notes Cinderpaw keeps
/// about past conversations, or delete one. Fire-and-forget; the sidecar
/// answers with a `memory_notes_result` line paired by `request_id`, which
/// Rust forwards over `cinderpaw://agent-output`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_memory_notes(
    state: State<'_, AppState>,
    request_id: String,
    op: String,
    note_id: Option<u32>,
) -> Result<(), String> {
    if op != "list" && op != "delete" {
        return Err(format!("invalid memory notes op '{op}'"));
    }
    let mut msg = serde_json::json!({ "type": "memory_notes", "id": request_id, "notesOp": op });
    if let Some(n) = note_id {
        msg["noteId"] = serde_json::Value::from(n);
    }
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "Cinderpaw's agent is not running. Try again in a moment.".to_string())?
            .clone()
    };
    tx.send(msg.to_string()).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// The Leaderboard tab's "Your numbers" and the consent screens' "what is sent".
/// Fire-and-forget; the sidecar answers `usage_summary_result` paired by id.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_usage_summary(state: State<'_, AppState>, request_id: String) -> Result<(), String> {
    let msg = serde_json::json!({ "type": "usage_summary", "id": request_id });
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "Cinderpaw's agent is not running. Try again in a moment.".to_string())?
            .clone()
    };
    tx.send(msg.to_string()).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Metacognition — answer, refuse or dismiss a question the improvement loop
/// asked the user. `action` is validated HERE, same as the patch gate; the
/// answer text is required for "answer" and ignored otherwise. The sidecar
/// re-emits `code_patches` (the questions ride on that card).
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_question_resolve(
    state: State<'_, AppState>,
    question_id: String,
    action: String,
    answer: Option<String>,
) -> Result<(), String> {
    if action != "answer" && action != "refuse" && action != "dismiss" {
        return Err(format!("invalid action '{action}' — answer|refuse|dismiss"));
    }
    if action == "answer" && answer.as_deref().map(str::trim).unwrap_or("").is_empty() {
        return Err("an answer needs text".to_string());
    }
    let msg = serde_json::json!({
        "type": "rsi_question_resolve",
        "id": question_id,
        "questionAction": action,
        "answer": answer,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Faza 2 Slice 5 — approval gate: approve or reject one pending code patch.
/// `action` is validated HERE so a compromised webview cannot smuggle another
/// verb; an approval also live-applies in the sidecar when the source repo is
/// configured. The sidecar acks with `code_patch_resolved` + a refreshed
/// `code_patches` line.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_code_patch_resolve(
    state: State<'_, AppState>,
    patch_id: String,
    action: String,
) -> Result<(), String> {
    if action != "approve" && action != "reject" {
        return Err(format!("invalid action '{action}' — approve|reject"));
    }
    let msg = serde_json::json!({
        "type": "rsi_code_patch_resolve",
        "id": patch_id,
        "patchAction": action,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Agent Cowork S6 — ask the sidecar to replay one thread's cowork messages.
///
/// Fire-and-forget: the answer arrives as a `cowork_history_result` event on
/// the normal stream, paired by thread id. The panel is otherwise live-only,
/// so reopening a chat where teammates had worked showed nothing at all even
/// though every row was still in the mailbox.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_cowork_history(
    state: State<'_, AppState>,
    thread_id: Option<String>,
) -> Result<(), String> {
    let tid = thread_id.as_deref().unwrap_or("").trim().to_string();
    let msg = serde_json::json!({
        "type": "cowork_history",
        "threadId": tid,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// The teammate roster for the Settings list: `list`, or `remove` one.
///
/// One command for both, like `cinderpaw_artifact_op`: each inbound type costs a
/// command, a binding and a line in three allow-lists. Fire-and-forget; the
/// answer arrives as a `cowork_team_result` event carrying the roster as it
/// stands after the action. The action is checked HERE so a compromised
/// webview cannot smuggle another verb through.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_cowork_team(
    state: State<'_, AppState>,
    action: String,
    agent_id: Option<String>,
) -> Result<(), String> {
    // "hire" names a starter teammate by id (onboarding's team card); the engine owns its
    // instructions and tools, so nothing else can come through here.
    if action != "list" && action != "remove" && action != "hire" {
        return Err(format!("unknown team action: {action}"));
    }
    if action != "list" && agent_id.as_deref().map_or(true, |s| s.trim().is_empty()) {
        return Err("no teammate selected".to_string());
    }
    let msg = serde_json::json!({
        "type": "cowork_team_op",
        "teamAction": action,
        "toAgentId": agent_id,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatSpendView {
    limit_usd: Option<f64>,
    used_usd: f64,
}

/// Read or change a chat's model spending limit. SQLite stays owned by the sidecar.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_chat_spend(
    state: State<'_, AppState>,
    session_id: String,
    set_limit: bool,
    limit_usd: Option<f64>,
) -> Result<ChatSpendView, String> {
    let unavailable = "Cinderpaw is still starting up. Try again in a moment.";
    let sender = state.cinderpaw_agent_tx.lock().as_ref().cloned()
        .ok_or_else(|| unavailable.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let mut receiver = state.runtime.events_tx.subscribe();
    let request = serde_json::json!({
        "type": "chat_spend",
        "id": id,
        "sessionId": session_id,
        "chatSpendAction": if set_limit { "set" } else { "get" },
        "chatSpendLimitUsd": limit_usd,
    });
    tokio::time::timeout(std::time::Duration::from_secs(8), async {
        sender.send(request.to_string()).await.map_err(|_| unavailable.to_string())?;
        loop {
            let event = match receiver.recv().await {
                Ok(event) => event,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => return Err(unavailable.to_string()),
            };
            if event.event != "cinderpaw://agent-output" { continue; }
            let Some(line) = event.payload.get("data").and_then(|value| value.as_str()) else { continue; };
            let Ok(reply) = serde_json::from_str::<serde_json::Value>(line) else { continue; };
            if reply["type"] != "chat_spend_result" || reply["id"].as_str() != Some(id.as_str()) { continue; }
            if let Some(error) = reply["error"].as_str() { return Err(error.to_string()); }
            return serde_json::from_value(reply).map_err(|_| "Could not read the chat spending limit.".to_string());
        }
    }).await.map_err(|_| "The spending limit took too long to load. Try again.".to_string())?
}

/// The workspace panel's one door to the artifact store.
///
/// Fire-and-forget, like every other paired request here: the answer arrives as
/// an `artifact_result` event on the normal stream, matched by `id`.
///
/// ONE command for five actions on purpose. Each inbound message type costs a
/// command, a specta binding and a line in three allow-lists, and the panel
/// would have spent all of that five times to say the same word in five
/// spellings. The action is validated in the sidecar, next to the store it acts
/// on, which is also where export and delete reuse the agent's own permission
/// manifest: a click in the UI is refused in read-only mode, and cannot write
/// outside the workspace roots, for the same reason a tool call cannot.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_artifact_op(
    state: State<'_, AppState>,
    id: String,
    action: String,
    artifact_id: Option<String>,
    version: Option<i64>,
    dest: Option<String>,
    // `write` only: the person's edited text. Rides the plain `content` field
    // the sidecar's inbound message already has.
    content: Option<String>,
) -> Result<(), String> {
    let msg = serde_json::json!({
        "type": "artifact_op",
        "id": id,
        "artifactAction": action,
        "artifactId": artifact_id,
        "artifactVersion": version,
        "dest": dest,
        "content": content,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Agent Cowork S6 — send a message the person typed in the Agent Cowork
/// panel straight to one teammate's inbox.
///
/// Direct on purpose. Asking the main agent to pass it along costs a whole
/// model turn to retype something the human already wrote, and lets the
/// wording drift on the way — the telephone game Darius named. The sidecar
/// validates the teammate id against the roster; empty bodies are rejected
/// here so a stray Enter cannot wake an agent for nothing.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_cowork_send_message(
    state: State<'_, AppState>,
    to_agent_id: String,
    body: String,
    thread_id: Option<String>,
) -> Result<(), String> {
    if to_agent_id.trim().is_empty() {
        return Err("no teammate selected".to_string());
    }
    if body.trim().is_empty() {
        return Err("message is empty".to_string());
    }
    let msg = serde_json::json!({
        "type": "cowork_user_message",
        "toAgentId": to_agent_id,
        "body": body,
        "threadId": thread_id,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Agent Cowork S4 — approval gate: forward the user's approve/deny answer
/// for one cowork approval request to the sidecar. `action` is validated HERE
/// so a compromised webview cannot smuggle another verb. Fire-and-forget; the
/// sidecar acks through the `cowork_event` stream (approval_approved /
/// approval_denied), which also closes the chat bubble.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_cowork_approval_resolve(
    state: State<'_, AppState>,
    request_id: String,
    action: String,
) -> Result<(), String> {
    if action != "approve" && action != "reject" {
        return Err(format!("invalid action '{action}' — approve|reject"));
    }
    let msg = serde_json::json!({
        "type": "cowork_approval_resolve",
        "id": request_id,
        "approvalAction": action,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Faza 4 (L2 LoRA) — personal-adaptation gate: ask the sidecar for the LoRA
/// review inbox + per-domain champions. Fire-and-forget; the sidecar replies
/// with one `lora_reviews` line forwarded over `cinderpaw://agent-output`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_lora_reviews_list(state: State<'_, AppState>) -> Result<(), String> {
    let msg = serde_json::json!({ "type": "rsi_lora_reviews_list" }).to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Faza 4 (L2 LoRA) — approve or reject one LoRA review card. `action` is
/// validated HERE (same rule as code patches: the webview can't smuggle
/// another verb). An approval promotes the adapter to domain champion AND
/// applies it to the loaded model live. Sidecar acks with
/// `lora_review_resolved` + a refreshed `lora_reviews`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_lora_review_resolve(
    state: State<'_, AppState>,
    card_id: String,
    action: String,
) -> Result<(), String> {
    if action != "approve" && action != "reject" {
        return Err(format!("invalid action '{action}' — approve|reject"));
    }
    let msg = serde_json::json!({
        "type": "rsi_lora_review_resolve",
        "id": card_id,
        "loraAction": action,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Faza 4 (L2 LoRA) — run one training cycle (dataset → trainer → paired eval
/// → review card). Fire-and-forget; progress lands as a `lora_train_result`
/// line + a refreshed `lora_reviews`. Training needs a local primary model and
/// CINDERPAW_LORA_TRAINER_BIN on the sidecar's env — without them the sidecar
/// reports a clear "training unavailable" reason instead of erroring here.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_lora_train(state: State<'_, AppState>, domain: Option<String>) -> Result<(), String> {
    let msg = serde_json::json!({
        "type": "rsi_lora_train",
        "loraDomain": domain.unwrap_or_else(|| "general".into()),
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Reactive-tree drill-down: ask the sidecar for the real member memories of a
/// top-level RAPTOR cluster. Fire-and-forget like the benchmark — the sidecar
/// replies with a `fractal_cluster_leaves_result` line (paired by `request_id`)
/// which Rust forwards over `cinderpaw://agent-output`; the React tree correlates by
/// id. Returns once the request is queued.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_fractal_cluster_leaves(
    state: State<'_, AppState>,
    request_id: String,
    cluster_index: u32,
) -> Result<(), String> {
    let msg = serde_json::json!({
        "type": "fractal_cluster_leaves",
        "id": request_id,
        "clusterIndex": cluster_index,
    })
    .to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(msg).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Forward the user's `ask_user` selection back to the Cinderpaw Agent sidecar.
///
/// The React side calls this after the user picks an option in the
/// `AskUserCard`. Without this command the sidecar never receives the
/// user's response, the pending `AskUserBridge.ask()` Promise hangs, and
/// the agent eventually times out (regression test for the v0.1.x bug
/// where the user reported "I picked an answer and the agent
/// immediately said it timed out").
///
/// `request_id` matches the `id` of the original outbound `ask_user`
/// event. `answers` is the user's selection (1 answer per question).
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_ask_user_response(
    state: State<'_, AppState>,
    request_id: String,
    answers: Vec<cinderpaw_agent::AskUserAnswer>,
) -> Result<(), String> {
    let line = cinderpaw_agent::build_ask_user_response_line(&request_id, &answers)?;
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(line).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// The person's answer to a `heads_up` card ("Learn more", "I already knew
/// this", "Dismiss"). Fire-and-forget: the agent never waits on it, the sidecar
/// only uses "knew" to flag less of the obvious in that chat.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_heads_up_answer(
    state: State<'_, AppState>,
    session_id: String,
    heads_up_id: String,
    choice: String,
) -> Result<(), String> {
    let line = heads_up_answer_line(&session_id, &heads_up_id, &choice)?;
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(line).await.map_err(|e| e.to_string())?;
    Ok(())
}

fn heads_up_answer_line(session_id: &str, heads_up_id: &str, choice: &str) -> Result<String, String> {
    if !matches!(choice, "more" | "knew" | "dismiss") {
        return Err(format!("invalid heads-up choice '{choice}'"));
    }
    if heads_up_id.trim().is_empty() {
        return Err("a heads-up answer needs the card's id".to_string());
    }
    Ok(serde_json::json!({
        "type": "heads_up_answer",
        "sessionId": session_id,
        "headsUpId": heads_up_id,
        "headsUpChoice": choice,
    })
    .to_string())
}

/// The Tasks page and the task card's one door to the scheduler: `list`,
/// `add`, `remove` or `toggle`. Fire-and-forget like the others: the answer is
/// a `cron_list_result` on the normal stream, matched by `request_id`, holding
/// the whole list after the change. Checked here, so a compromised webview
/// cannot send the sidecar a malformed job.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn cinderpaw_cron_op(
    state: State<'_, AppState>,
    request_id: String,
    action: String,
    job_id: Option<String>,
    name: Option<String>,
    task: Option<String>,
    schedule: Option<serde_json::Value>,
    kind: Option<String>,
    session_id: Option<String>,
    enabled: Option<bool>,
) -> Result<(), String> {
    // Keep the existing command arity within Specta's supported function limit.
    let mut schedule = schedule;
    let options = schedule.as_mut().and_then(|s| s.as_object_mut()).and_then(|s| s.remove("taskOptions"));
    let line = cron_op_line(&request_id, &action, job_id, name, task, schedule, kind, session_id, enabled)?;
    let mut payload: serde_json::Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    if let Some(options) = options {
        if let Some(cap) = options.get("budgetUsd") {
            let amount = cap.as_f64().ok_or("spending limit must be a number")?;
            if !amount.is_finite() || amount < 0.0 { return Err("spending limit must be nonnegative".into()); }
            payload["budgetUsd"] = cap.clone();
        }
        if let Some(days) = options.get("expiryDays") {
            let value = days.as_f64().ok_or("expiry must be a number")?;
            if !(1.0..=365.0).contains(&value) { return Err("expiry must be 1 to 365 days".into()); }
            payload["expiryDays"] = days.clone();
        }
        if let Some(watch) = options.get("watch") { payload["watch"] = watch.clone(); }
        if let Some(owner) = options.get("ownerAgentId") {
            if !owner.is_null() && !owner.is_string() {
                return Err("Pick a teammate for this task.".into());
            }
            payload["ownerAgentId"] = owner.clone();
        }
        // "Send it to me on WhatsApp": the result goes to the phone even while the
        // window has focus. Only on a new task, which is the one with a delivery.
        if options.get("toPhone").and_then(|v| v.as_bool()) == Some(true) && payload["delivery"].is_object() {
            payload["delivery"]["phone"] = serde_json::Value::Bool(true);
        }
        if action == "limit" {
            // The weekly limit for all scheduled tasks: a positive amount, or null for none.
            let limit = options.get("weeklyLimitUsd").cloned().unwrap_or(serde_json::Value::Null);
            if !limit.is_null() && !limit.as_f64().map(|v| v.is_finite() && v > 0.0).unwrap_or(false) {
                return Err("the weekly limit must be more than $0".into());
            }
            payload["taskLimit"] = serde_json::json!({ "weeklyUsd": limit });
        }
    }
    let line = payload.to_string();
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(line).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn cron_op_line(
    request_id: &str,
    action: &str,
    job_id: Option<String>,
    name: Option<String>,
    task: Option<String>,
    schedule: Option<serde_json::Value>,
    kind: Option<String>,
    session_id: Option<String>,
    enabled: Option<bool>,
) -> Result<String, String> {
    let present = |s: &Option<String>| s.as_deref().map(|v| !v.trim().is_empty()).unwrap_or(false);
    let msg = match action {
        "list" => serde_json::json!({ "type": "cron_list", "id": request_id }),
        "followups" => serde_json::json!({ "type": "cron_list", "id": request_id, "followUps": true }),
        // The Tasks page's "Send a test": a real notice to the owner's phone,
        // answered with where it went (28 Oct, Darius: notifications must be
        // ultra simple to get, and proven, not promised).
        "test_notify" => serde_json::json!({ "type": "cron_list", "id": request_id, "testNotify": true }),
        "limit" => serde_json::json!({ "type": "cron_list", "id": request_id }),
        "add" | "edit" => {
            if action == "edit" && !present(&job_id) { return Err("no task selected".into()); }
            if !present(&name) || !present(&task) {
                return Err("a task needs a name and what to do".to_string());
            }
            let sched = schedule.ok_or("a task needs a schedule")?;
            if !matches!(sched.get("kind").and_then(|k| k.as_str()), Some("cron" | "every" | "at")) {
                return Err("unknown schedule".to_string());
            }
            let kind = kind.unwrap_or_else(|| "agent".to_string());
            if kind != "agent" && kind != "reminder" && kind != "watch" {
                return Err(format!("unknown task kind '{kind}'"));
            }
            serde_json::json!({
                "type": "cron_add", "requestId": request_id, "name": name, "task": task,
                "id": job_id,
                "schedule": sched, "kind": kind,
                // The result comes back to the chat that offered it.
                "delivery": if action == "edit" { serde_json::Value::Null } else { serde_json::json!({ "kind": "chat", "sessionId": session_id.unwrap_or_else(|| "cron".to_string()) }) },
            })
        }
        "remove" if present(&job_id) => serde_json::json!({ "type": "cron_remove", "requestId": request_id, "id": job_id }),
        "toggle" if present(&job_id) && enabled.is_some() => {
            serde_json::json!({ "type": "cron_toggle", "requestId": request_id, "id": job_id, "enabled": enabled })
        }
        "remove" | "toggle" => return Err("no task selected".to_string()),
        // The unfinished-work card was opened or closed: counted, nothing runs.
        "nudge_opened" | "nudge_dismissed" if present(&job_id) => serde_json::json!({
            "type": "nudge_reaction", "id": request_id, "sourceId": job_id,
            "outcome": if action == "nudge_opened" { "opened" } else { "dismissed" },
        }),
        "nudge_opened" | "nudge_dismissed" => return Err("no card selected".to_string()),
        // Undo on a line of "What I learned": that kind and time of day start counting again.
        "learned_undo" if present(&job_id) => serde_json::json!({ "type": "learned_undo", "id": request_id, "sourceId": job_id }),
        "learned_undo" => return Err("no line selected".to_string()),
        // Remove on a page the agent composed (spec 4.14): the page id.
        "page_remove" if present(&job_id) => serde_json::json!({ "type": "page_remove", "id": request_id, "sourceId": job_id }),
        "page_remove" => return Err("no page selected".to_string()),
        // Yes / Not now on a question card: "pageId:cardIndex", and which button.
        "page_answer" if present(&job_id) && enabled.is_some() => serde_json::json!({ "type": "page_answer", "id": request_id, "sourceId": job_id, "enabled": enabled }),
        "page_answer" => return Err("no answer selected".to_string()),
        // "Send my numbers": pressed by the person; the engine sends counts only and logs them first.
        "numbers_send" => serde_json::json!({ "type": "numbers_send", "id": request_id }),
        // The window was focused: the person is at the computer, so a nudge
        // rings here instead of on the phone.
        "presence" => serde_json::json!({ "type": "presence", "id": request_id }),
        // "Follow-up suggestions": a person who said no is never written to on the phone.
        "followups_setting" => serde_json::json!({
            "type": "followups_setting", "id": request_id, "enabled": enabled.ok_or("on or off?")?,
        }),
        // The first message after a model is connected: the model writes it from
        // the app names (one per line, in `task`; empty when they could not be read).
        "welcome" if present(&session_id) => serde_json::json!({
            "type": "welcome", "id": request_id, "sessionId": session_id, "content": task.unwrap_or_default(),
        }),
        "welcome" => return Err("a welcome needs a chat".to_string()),
        other => return Err(format!("unknown task action '{other}'")),
    };
    Ok(msg.to_string())
}

#[cfg(test)]
mod cron_op_tests {
    use super::cron_op_line;

    #[test]
    fn add_carries_kind_schedule_and_the_chat_it_came_from() {
        let line = cron_op_line(
            "r1", "add", None, Some("Call the bank".into()), Some("Call them.".into()),
            Some(serde_json::json!({ "kind": "at", "isoTimestamp": "2026-10-26T07:00:00.000Z" })),
            Some("reminder".into()), Some("chat-9".into()), None,
        )
        .unwrap();
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["type"], "cron_add");
        assert_eq!(v["requestId"], "r1");
        assert_eq!(v["kind"], "reminder");
        assert_eq!(v["delivery"]["sessionId"], "chat-9");
    }

    #[test]
    fn refuses_what_the_sidecar_could_not_answer() {
        assert!(cron_op_line("r", "add", None, Some("x".into()), Some(" ".into()), Some(serde_json::json!({"kind":"cron"})), None, None, None).is_err());
        assert!(cron_op_line("r", "add", None, Some("x".into()), Some("y".into()), Some(serde_json::json!({"kind":"sometimes"})), None, None, None).is_err());
        assert!(cron_op_line("r", "add", None, Some("x".into()), Some("y".into()), Some(serde_json::json!({"kind":"cron"})), Some("shell".into()), None, None).is_err());
        assert!(cron_op_line("r", "remove", None, None, None, None, None, None, None).is_err());
        assert!(cron_op_line("r", "toggle", Some("j".into()), None, None, None, None, None, None).is_err());
        assert!(cron_op_line("r", "drop_table", None, None, None, None, None, None, None).is_err());
        assert!(cron_op_line("r", "list", None, None, None, None, None, None, None).is_ok());
        assert!(cron_op_line("r", "limit", None, None, None, None, None, None, None).unwrap().contains("cron_list"));
        assert!(cron_op_line("r", "limit", None, None, None, None, None, None, None).unwrap().contains("cron_list"));
    }

    #[test]
    fn a_card_reaction_names_the_card_and_what_was_done() {
        let line = cron_op_line("r", "nudge_dismissed", Some("run-1".into()), None, None, None, None, None, None).unwrap();
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["type"], "nudge_reaction");
        assert_eq!(v["sourceId"], "run-1");
        assert_eq!(v["outcome"], "dismissed");
        let opened: serde_json::Value = serde_json::from_str(&cron_op_line("r", "nudge_opened", Some("run-1".into()), None, None, None, None, None, None).unwrap()).unwrap();
        assert_eq!(opened["outcome"], "opened");
        assert!(cron_op_line("r", "nudge_opened", None, None, None, None, None, None, None).is_err());
    }

    #[test]
    fn page_remove_names_the_page() {
        let v: serde_json::Value = serde_json::from_str(&cron_op_line("r", "page_remove", Some("ab12cd34".into()), None, None, None, None, None, None).unwrap()).unwrap();
        assert_eq!(v["type"], "page_remove");
        assert_eq!(v["sourceId"], "ab12cd34");
        assert!(cron_op_line("r", "page_remove", None, None, None, None, None, None, None).is_err());
    }

    #[test]
    fn page_answer_names_the_card_and_the_button() {
        let v: serde_json::Value = serde_json::from_str(&cron_op_line("r", "page_answer", Some("ab12cd34:2".into()), None, None, None, None, None, Some(true)).unwrap()).unwrap();
        assert_eq!(v["type"], "page_answer");
        assert_eq!(v["sourceId"], "ab12cd34:2");
        assert_eq!(v["enabled"], true);
        assert!(cron_op_line("r", "page_answer", Some("ab12cd34:2".into()), None, None, None, None, None, None).is_err());
    }

    #[test]
    fn learned_undo_names_the_line() {
        let v: serde_json::Value = serde_json::from_str(&cron_op_line("r", "learned_undo", Some("followup:evening".into()), None, None, None, None, None, None).unwrap()).unwrap();
        assert_eq!(v["type"], "learned_undo");
        assert_eq!(v["sourceId"], "followup:evening");
        assert!(cron_op_line("r", "learned_undo", None, None, None, None, None, None, None).is_err());
        let n: serde_json::Value = serde_json::from_str(&cron_op_line("r", "numbers_send", None, None, None, None, None, None, None).unwrap()).unwrap();
        assert_eq!(n["type"], "numbers_send");
    }

    #[test]
    fn presence_and_the_follow_up_switch_reach_the_engine() {
        let p: serde_json::Value = serde_json::from_str(&cron_op_line("r", "presence", None, None, None, None, None, None, None).unwrap()).unwrap();
        assert_eq!(p["type"], "presence");
        let off: serde_json::Value = serde_json::from_str(&cron_op_line("r", "followups_setting", None, None, None, None, None, None, Some(false)).unwrap()).unwrap();
        assert_eq!(off["type"], "followups_setting");
        assert_eq!(off["enabled"], false);
        assert!(cron_op_line("r", "followups_setting", None, None, None, None, None, None, None).is_err());
    }

    #[test]
    fn the_welcome_carries_the_chat_and_the_app_names() {
        let w: serde_json::Value = serde_json::from_str(&cron_op_line("r", "welcome", None, None, Some("Figma\nSteam".into()), None, None, Some("chat-1".into()), None).unwrap()).unwrap();
        assert_eq!(w["type"], "welcome");
        assert_eq!(w["sessionId"], "chat-1");
        assert_eq!(w["content"], "Figma\nSteam");
        let none: serde_json::Value = serde_json::from_str(&cron_op_line("r", "welcome", None, None, None, None, None, Some("chat-1".into()), None).unwrap()).unwrap();
        assert_eq!(none["content"], "");
        assert!(cron_op_line("r", "welcome", None, None, Some("Figma".into()), None, None, None, None).is_err());
    }
}

/// Cancel a pending `ask_user` request (user clicked Skip, or the UI is
/// tearing down). The sidecar calls `AskUserBridge.cancel(id, reason)`
/// which rejects the tool's `await ctx.askUser.ask(...)` with the
/// supplied reason. The agent loop sees the rejection and continues
/// with whatever fallback the model chose for the missing input.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cinderpaw_ask_user_cancel(
    state: State<'_, AppState>,
    request_id: String,
    reason: Option<String>,
) -> Result<(), String> {
    let line = cinderpaw_agent::build_ask_user_cancel_line(&request_id, reason.as_deref())?;
    let tx = {
        let guard = state.cinderpaw_agent_tx.lock();
        guard
            .as_ref()
            .ok_or_else(|| "cinderpaw-agent is not running".to_string())?
            .clone()
    };
    tx.send(line).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod meta_tests {
    use super::meta_message;

    #[test]
    fn card_answers_carry_the_card_id_and_need_one() {
        let v: serde_json::Value = serde_json::from_str(&meta_message("approve", Some("gen-3-42")).unwrap()).unwrap();
        assert_eq!(v["type"], "meta_approve");
        assert_eq!(v["id"], "gen-3-42");
        assert!(meta_message("deny", None).is_err());
        assert!(meta_message("deny", Some("  ")).is_err());
    }

    #[test]
    fn heads_up_answers_name_the_card_and_a_known_choice() {
        let v: serde_json::Value =
            serde_json::from_str(&super::heads_up_answer_line("s1", "card-1", "knew").unwrap()).unwrap();
        assert_eq!(v["type"], "heads_up_answer");
        assert_eq!(v["headsUpId"], "card-1");
        assert_eq!(v["headsUpChoice"], "knew");
        assert!(super::heads_up_answer_line("s1", "card-1", "maybe").is_err());
        assert!(super::heads_up_answer_line("s1", " ", "dismiss").is_err());
    }

    #[test]
    fn plain_ops_pass_and_unknown_ops_are_refused() {
        let v: serde_json::Value = serde_json::from_str(&meta_message("proposal", None).unwrap()).unwrap();
        assert_eq!(v["type"], "meta_proposal");
        assert!(meta_message("status", None).is_ok());
        assert!(meta_message("wipe", None).is_err());
    }
}
