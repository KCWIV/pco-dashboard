import { esc, stPill } from "../utils.js";
import { api } from "../api.js";

const chatHistory = [
  {
    role: "bot",
    text: "Hi! Ask me anything about City Church's Planning Center data in plain English—attendance trends, Easter numbers, missing headcounts, serve team leaders, who's going quiet, City Kids, Life Groups, or birthdays.",
    sources: ["Synced 52-week cache · Read-only PCO policy"],
  },
];

const SUGGESTIONS = [
  "How was Sunday?",
  "Is any Sunday data missing?",
  "How was Easter 2026?",
  "Which teams need attention?",
  "Who leads Host Team?",
  "Who went quiet recently?",
  "How are Life Groups doing?",
  "Any birthdays this week?",
];

function formatMarkdownLite(text) {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br>");
}

export function renderAssistantView(container, state, { refreshView }) {
  const userRole = (state.user && state.user.role) || "admin";
  const tierLabel = userRole === "admin" ? "Admin (full access)" : userRole === "ministry_lead" ? "Ministry Lead (scoped)" : "Staff (aggregate counts)";

  container.innerHTML = `
    <div class="panel chat-wrap">
      <div class="panel-head">
        <div>
          <div class="ph-title">Ask the Dashboard</div>
          <div class="ph-sub">Plain-English answers over your synced Planning Center cache · Every query is audited</div>
        </div>
        ${stPill("find", "Tier: " + tierLabel)}
      </div>

      <div class="chips" style="margin-bottom:12px" id="chat-suggestions">
        ${SUGGESTIONS.map(s => `<button class="chip soft" data-q="${esc(s)}">${esc(s)}</button>`).join("")}
      </div>

      <div class="chat-messages" id="chat-messages">
        ${chatHistory.map(m => `
          <div class="chat-msg ${m.role}">
            <div>${formatMarkdownLite(m.text)}</div>
            ${m.sources && m.sources.length ? `<div class="chat-sources">Sources: ${esc(m.sources.join(" · "))}</div>` : ""}
          </div>
        `).join("")}
      </div>

      <form class="chat-input-bar" id="chat-form">
        <input class="input" id="chat-input" style="flex:1" type="text" placeholder="Ask about attendance, teams, City Kids, Life Groups, or follow-ups…" autocomplete="off"/>
        <button class="btn-brand" type="submit">Ask →</button>
      </form>
    </div>
  `;

  const msgsEl = container.querySelector("#chat-messages");
  if (msgsEl) msgsEl.scrollTop = msgsEl.scrollHeight;

  const submitQuestion = async q => {
    const trimmed = String(q || "").trim();
    if (!trimmed) return;
    chatHistory.push({ role: "user", text: trimmed });
    refreshView();
    try {
      const res = await api.askAssistant(trimmed);
      chatHistory.push({ role: "bot", text: res.answer, sources: res.sources || [] });
    } catch (e) {
      chatHistory.push({ role: "bot", text: "Error: " + e.message, sources: [] });
    }
    refreshView();
  };

  container.querySelectorAll("#chat-suggestions button").forEach(btn => {
    btn.onclick = () => submitQuestion(btn.getAttribute("data-q"));
  });
  // A question typed into search lands here
  if (state.askQuestion) {
    const q = state.askQuestion;
    state.askQuestion = null;
    submitQuestion(q);
    return;
  }
  const form = container.querySelector("#chat-form");
  if (form) {
    form.onsubmit = e => {
      e.preventDefault();
      const inp = container.querySelector("#chat-input");
      if (inp && inp.value.trim()) {
        const val = inp.value.trim();
        inp.value = "";
        submitQuestion(val);
      }
    };
  }
}
