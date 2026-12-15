const API_BASE = window.location.origin.startsWith("http")
  ? window.location.origin
  : "http://127.0.0.1:8000";

const STORAGE_DAILY_LIMIT_KEY = "deadlinesense_daily_limit_hours";

const navButtons = Array.from(document.querySelectorAll("[data-nav-view]"));
const viewSections = Array.from(document.querySelectorAll("[data-view-panel]"));

const formEl = document.getElementById("add-task-form");
const loadSampleBtn = document.getElementById("load-sample-btn");
const toggleCompletedBtn = document.getElementById("toggle-completed-btn");
const statusEl = document.getElementById("api-status");
const feedbackBanner = document.getElementById("feedback-banner");

const dailyLimitInput = document.getElementById("daily-limit-input");
const applyDailyLimitBtn = document.getElementById("apply-daily-limit-btn");
const activeDailyLimitLabel = document.getElementById("active-daily-limit-label");

const kpiPendingHoursEl = document.getElementById("kpi-pending-hours");
const kpiCollisionDaysEl = document.getElementById("kpi-collision-days");
const kpiIncompleteCountEl = document.getElementById("kpi-incomplete-count");
const kpiOverflowHoursEl = document.getElementById("kpi-overflow-hours");

const overloadBanner = document.getElementById("overload-banner");
const overloadSummary = document.getElementById("overload-summary");
const overloadDetails = document.getElementById("overload-details");

const collisionRulesTextEl = document.getElementById("collision-rules-text");
const collisionsListEl = document.getElementById("collisions-list");

const searchTaskInput = document.getElementById("search-task-input");
const filterPrioritySelect = document.getElementById("filter-priority-select");

const prioritizedListEl = document.getElementById("prioritized-tasks-list");
const completedSectionEl = document.getElementById("completed-tasks-section");
const completedListEl = document.getElementById("completed-tasks-list");

const studyPlanGridEl = document.getElementById("study-plan-grid");
const overflowBadgeEl = document.getElementById("overflow-badge");

let showCompleted = false;
let completedTasksCache = [];
let latestAnalysis = null;
let activeView = "dashboard";

let dueDateChartInstance = null;
let dailyStudyChartInstance = null;
let subjectChartInstance = null;

function getSavedDailyLimit() {
  const saved = Number(localStorage.getItem(STORAGE_DAILY_LIMIT_KEY));
  if (Number.isFinite(saved) && saved > 0 && saved <= 24) {
    return saved;
  }
  return 3.0;
}

function getCurrentDailyLimit() {
  const raw = Number(dailyLimitInput?.value);
  if (Number.isFinite(raw) && raw > 0 && raw <= 24) {
    return raw;
  }
  return getSavedDailyLimit();
}

function formatOffsetDate(daysFromToday) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromToday);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function showFeedback(message, isError = false) {
  feedbackBanner.textContent = message;
  feedbackBanner.className = isError
    ? "rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800"
    : "rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800";
  feedbackBanner.classList.remove("hidden");
}

function clearFeedback() {
  feedbackBanner.classList.add("hidden");
}

function getPriorityTier(score) {
  if (score >= 75) {
    return {
      key: "high",
      label: "High",
      classes: "bg-red-100 text-red-800 border-red-200",
    };
  }
  if (score >= 45) {
    return {
      key: "medium",
      label: "Medium",
      classes: "bg-amber-100 text-amber-800 border-amber-200",
    };
  }
  return {
    key: "low",
    label: "Low",
    classes: "bg-emerald-100 text-emerald-800 border-emerald-200",
  };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function setActiveView(viewName) {
  activeView = viewName;

  navButtons.forEach((btn) => {
    const isSelected = btn.getAttribute("data-nav-view") === viewName;
    btn.className = isSelected
      ? "w-full flex items-center justify-between rounded-lg bg-indigo-600 px-3.5 py-2.5 text-sm font-semibold text-white transition"
      : "w-full flex items-center justify-between rounded-lg px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 transition";
  });

  viewSections.forEach((panel) => {
    const viewsForPanel = (panel.getAttribute("data-view-panel") || "")
      .split(",")
      .map((s) => s.trim());
    if (viewsForPanel.includes(viewName)) {
      panel.classList.remove("hidden");
    } else {
      panel.classList.add("hidden");
    }
  });

  if (viewName === "dashboard" && latestAnalysis) {
    renderCharts(latestAnalysis, getCurrentDailyLimit());
  }
}

function renderKpis(analysis) {
  const incomplete = analysis.prioritized_incomplete_tasks || [];
  const totalPendingHours = incomplete.reduce(
    (sum, t) => sum + Number(t.effort_hours || 0),
    0
  );
  const overloadedDates = analysis.overloaded_dates || [];
  const overflow = Number(analysis.study_plan?.unscheduled_overflow_hours || 0);

  if (kpiPendingHoursEl) {
    kpiPendingHoursEl.textContent = `${round2(totalPendingHours)}h`;
  }
  if (kpiCollisionDaysEl) {
    kpiCollisionDaysEl.textContent = String(overloadedDates.length);
  }
  if (kpiIncompleteCountEl) {
    kpiIncompleteCountEl.textContent = String(incomplete.length);
  }
  if (kpiOverflowHoursEl) {
    kpiOverflowHoursEl.textContent = `${round2(overflow)}h`;
  }
}

function round2(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

function renderOverloadBanner(analysis) {
  const overloadedGroups = (analysis.grouped_by_due_date || []).filter(
    (group) => group.overloaded_day
  );

  if (overloadedGroups.length === 0) {
    overloadBanner.classList.add("hidden");
    return;
  }

  overloadBanner.classList.remove("hidden");
  const rules = analysis.collision_rules;
  overloadSummary.textContent = `${overloadedGroups.length} due date(s) triggered a collision (>${rules?.effort_threshold_hours ?? 4.0}h effort or ${rules?.task_count_threshold ?? 3}+ tasks).`;
  overloadDetails.innerHTML = overloadedGroups
    .map((g) => {
      const reasons = (g.collision_reasons || []).join("; ");
      return `<li><strong>${escapeHtml(g.due_date)}</strong>: ${g.task_count} task(s), ${g.total_effort_hours}h total effort${reasons ? ` — <em>${escapeHtml(reasons)}</em>` : ""}</li>`;
    })
    .join("");
}

function renderCollisionsPanel(analysis) {
  if (!collisionsListEl) return;

  const rules = analysis.collision_rules;
  if (collisionRulesTextEl && rules) {
    collisionRulesTextEl.textContent = `Collision Rule: A due date is flagged when total effort exceeds ${rules.effort_threshold_hours}h OR has ${rules.task_count_threshold}+ tasks. Study planner respects your custom daily limit (${getCurrentDailyLimit()}h/day).`;
  }

  const groups = analysis.grouped_by_due_date || [];
  if (groups.length === 0) {
    collisionsListEl.innerHTML = `
      <div class="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
        No due dates to analyze yet. Add tasks or click <strong>Load Sample Data</strong>.
      </div>
    `;
    return;
  }

  collisionsListEl.innerHTML = groups
    .map((g) => {
      const badge = g.overloaded_day
        ? `<span class="rounded-full bg-red-100 border border-red-200 px-2.5 py-0.5 text-xs font-semibold text-red-800">Collision</span>`
        : `<span class="rounded-full bg-emerald-100 border border-emerald-200 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">Within Threshold</span>`;

      const reasonsHtml =
        g.collision_reasons && g.collision_reasons.length > 0
          ? `<p class="text-xs font-medium text-red-700 mt-1">${escapeHtml(g.collision_reasons.join(" • "))}</p>`
          : "";

      const taskChips = (g.tasks || [])
        .map(
          (t) =>
            `<span class="inline-block rounded bg-white border border-slate-200 px-2 py-0.5 text-xs text-slate-700">${escapeHtml(t.title)} (${t.effort_hours}h, Imp ${t.importance}/5)</span>`
        )
        .join(" ");

      return `
        <div class="rounded-lg border ${g.overloaded_day ? "border-red-200 bg-red-50/50" : "border-slate-200 bg-slate-50/60"} p-4 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <strong class="text-sm text-slate-900">${escapeHtml(g.due_date)}</strong>
              ${badge}
            </div>
            <div class="text-xs font-semibold text-slate-700">
              ${g.task_count} task(s) · ${g.total_effort_hours}h total
            </div>
          </div>
          ${reasonsHtml}
          <div class="flex flex-wrap gap-1.5 pt-1">${taskChips}</div>
        </div>
      `;
    })
    .join("");
}

function getFilteredPrioritizedTasks(prioritizedTasks) {
  const query = (searchTaskInput?.value || "").trim().toLowerCase();
  const tierFilter = filterPrioritySelect?.value || "all";

  return (prioritizedTasks || []).filter((task) => {
    const tier = getPriorityTier(task.priority_score);
    const matchesTier = tierFilter === "all" || tier.key === tierFilter;
    const matchesQuery =
      !query ||
      task.title.toLowerCase().includes(query) ||
      task.subject.toLowerCase().includes(query);
    return matchesTier && matchesQuery;
  });
}

function renderPrioritizedTasks(prioritizedTasks) {
  const filtered = getFilteredPrioritizedTasks(prioritizedTasks);

  if (!filtered || filtered.length === 0) {
    prioritizedListEl.innerHTML = `
      <div class="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
        No matching incomplete tasks. Add a task or click <strong>Load Sample Data</strong>.
      </div>
    `;
    return;
  }

  prioritizedListEl.innerHTML = filtered
    .map((task) => {
      const badge = getPriorityTier(task.priority_score);
      const dueLabel =
        task.days_until_due < 0
          ? `${Math.abs(task.days_until_due)}d overdue`
          : task.days_until_due === 0
          ? "Due today"
          : `Due in ${task.days_until_due}d`;

      return `
        <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3.5">
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.classes}">
                ${badge.label}
              </span>
              <span class="text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md px-2 py-0.5">
                Score: ${task.priority_score}
              </span>
              <span class="text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-md px-2 py-0.5">
                ${escapeHtml(task.subject)}
              </span>
            </div>
            <h3 class="text-sm font-semibold text-slate-900">${escapeHtml(task.title)}</h3>
            <p class="text-xs text-slate-600">
              Due <strong>${escapeHtml(task.due_date)}</strong> (${dueLabel}) ·
              Importance <strong>${task.importance}/5</strong> ·
              Effort <strong>${task.effort_hours}h</strong>
            </p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-complete-id="${task.id}"
              class="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition"
            >
              Complete
            </button>
            <button
              type="button"
              data-delete-id="${task.id}"
              class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-red-50 hover:text-red-700 hover:border-red-200 transition"
            >
              Delete
            </button>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderCompletedTasks() {
  toggleCompletedBtn.textContent = showCompleted
    ? `Hide Completed (${completedTasksCache.length})`
    : `Show Completed (${completedTasksCache.length})`;

  if (!showCompleted || completedTasksCache.length === 0) {
    completedSectionEl.classList.add("hidden");
    return;
  }

  completedSectionEl.classList.remove("hidden");
  completedListEl.innerHTML = completedTasksCache
    .map(
      (task) => `
        <div class="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-100/70 px-3 py-2 text-xs text-slate-600">
          <div class="line-through">
            <strong class="text-slate-800">${escapeHtml(task.title)}</strong> (${escapeHtml(task.subject)}) — Due ${escapeHtml(task.due_date)}
          </div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              data-reopen-id="${task.id}"
              class="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
            >
              Reopen
            </button>
            <button
              type="button"
              data-delete-id="${task.id}"
              class="rounded border border-red-200 bg-white px-2 py-1 font-medium text-red-700 hover:bg-red-50"
            >
              Delete
            </button>
          </div>
        </div>
      `
    )
    .join("");
}

function renderStudyPlan(studyPlan, dailyLimit) {
  const days = studyPlan?.days || [];
  const overflow = studyPlan?.unscheduled_overflow_hours || 0;
  const effectiveLimit = Number(studyPlan?.max_daily_hours || dailyLimit || 3.0);

  if (activeDailyLimitLabel) {
    activeDailyLimitLabel.textContent = `${effectiveLimit}h/day`;
  }

  if (overflow > 0) {
    overflowBadgeEl.textContent = `${overflow}h unscheduled overflow`;
    overflowBadgeEl.classList.remove("hidden");
  } else {
    overflowBadgeEl.classList.add("hidden");
  }

  if (days.length === 0) {
    studyPlanGridEl.innerHTML = `
      <p class="text-sm text-slate-500 col-span-full">
        No upcoming study blocks scheduled.
      </p>
    `;
    return;
  }

  studyPlanGridEl.innerHTML = days
    .map((day) => {
      const pct = Math.min(
        100,
        Math.round((day.total_planned_hours / effectiveLimit) * 100)
      );
      const blocksHtml = day.blocks
        .map(
          (b) => `
            <li class="rounded-md bg-slate-50 border border-slate-200 p-2.5 text-xs">
              <div class="flex items-center justify-between font-semibold text-slate-800">
                <span>${escapeHtml(b.title)}</span>
                <span class="text-indigo-700 ml-2 shrink-0">${b.planned_hours}h</span>
              </div>
              <div class="text-slate-500 mt-0.5">
                ${escapeHtml(b.subject)} · Due ${escapeHtml(b.due_date)} · Imp ${b.importance}/5
              </div>
            </li>
          `
        )
        .join("");

      return `
        <article class="rounded-lg border border-slate-200 p-4 flex flex-col justify-between space-y-3">
          <div>
            <div class="flex items-center justify-between">
              <h3 class="text-sm font-bold text-slate-900">${escapeHtml(day.date)}</h3>
              <span class="text-xs font-semibold text-slate-700">${day.total_planned_hours}h / ${effectiveLimit}h</span>
            </div>
            <div class="w-full bg-slate-100 rounded-full h-1.5 mt-2 overflow-hidden">
              <div class="bg-indigo-600 h-1.5 rounded-full" style="width: ${pct}%"></div>
            </div>
            <ul class="mt-3 space-y-2">
              ${blocksHtml}
            </ul>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderCharts(analysis, dailyLimit) {
  if (typeof Chart === "undefined") return;

  const dueCanvas = document.getElementById("chart-due-workload");
  const dailyCanvas = document.getElementById("chart-daily-plan");
  const subjectCanvas = document.getElementById("chart-subject-effort");
  if (!dueCanvas || !dailyCanvas || !subjectCanvas) return;

  // Chart 1: Effort hours grouped by due date
  const groups = analysis.grouped_by_due_date || [];
  const dueLabels = groups.map((g) => g.due_date);
  const dueHours = groups.map((g) => g.total_effort_hours);
  const dueColors = groups.map((g) =>
    g.overloaded_day ? "rgba(220, 38, 38, 0.75)" : "rgba(79, 70, 229, 0.75)"
  );

  if (dueDateChartInstance) dueDateChartInstance.destroy();
  dueDateChartInstance = new Chart(dueCanvas, {
    type: "bar",
    data: {
      labels: dueLabels.length ? dueLabels : ["No Dates"],
      datasets: [
        {
          label: "Due Effort (h)",
          data: dueHours.length ? dueHours : [0],
          backgroundColor: dueColors.length ? dueColors : ["rgba(148, 163, 184, 0.5)"],
          borderRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { y: { beginAtZero: true } },
    },
  });

  // Chart 2: Planned daily study hours vs. user daily limit
  const planDays = analysis.study_plan?.days || [];
  const planLabels = planDays.map((d) => d.date);
  const planHours = planDays.map((d) => d.total_planned_hours);

  if (dailyStudyChartInstance) dailyStudyChartInstance.destroy();
  dailyStudyChartInstance = new Chart(dailyCanvas, {
    type: "bar",
    data: {
      labels: planLabels.length ? planLabels : ["No Plan Days"],
      datasets: [
        {
          label: "Planned Study (h)",
          data: planHours.length ? planHours : [0],
          backgroundColor: "rgba(16, 185, 129, 0.75)",
          borderRadius: 6,
        },
        {
          label: `Daily Limit (${dailyLimit}h)`,
          data: (planLabels.length ? planLabels : ["No Plan Days"]).map(() => dailyLimit),
          type: "line",
          borderColor: "rgba(217, 119, 6, 0.95)",
          borderDash: [5, 5],
          pointRadius: 0,
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { y: { beginAtZero: true } },
    },
  });

  // Chart 3: Effort distribution by subject (incomplete tasks)
  const subjectTotals = {};
  (analysis.prioritized_incomplete_tasks || []).forEach((task) => {
    const subj = task.subject || "General";
    subjectTotals[subj] = round2((subjectTotals[subj] || 0) + Number(task.effort_hours || 0));
  });
  const subjLabels = Object.keys(subjectTotals);
  const subjValues = Object.values(subjectTotals);
  const palette = [
    "#4f46e5",
    "#0ea5e9",
    "#10b981",
    "#f59e0b",
    "#ef4444",
    "#8b5cf6",
  ];

  if (subjectChartInstance) subjectChartInstance.destroy();
  subjectChartInstance = new Chart(subjectCanvas, {
    type: "doughnut",
    data: {
      labels: subjLabels.length ? subjLabels : ["No Pending Tasks"],
      datasets: [
        {
          data: subjValues.length ? subjValues : [1],
          backgroundColor: subjLabels.length
            ? subjLabels.map((_, idx) => palette[idx % palette.length])
            : ["#e2e8f0"],
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom" } },
    },
  });
}

async function refreshDashboard() {
  const dailyLimit = getCurrentDailyLimit();
  localStorage.setItem(STORAGE_DAILY_LIMIT_KEY, String(dailyLimit));

  try {
    const [analysisRes, completedRes] = await Promise.all([
      fetch(
        `${API_BASE}/analysis?max_daily_hours=${encodeURIComponent(dailyLimit)}`
      ),
      fetch(`${API_BASE}/tasks?completed=true`),
    ]);

    if (!analysisRes.ok || !completedRes.ok) {
      throw new Error("Backend returned a non-OK response");
    }

    const analysisData = await analysisRes.json();
    completedTasksCache = await completedRes.json();
    latestAnalysis = analysisData;

    statusEl.textContent = "API Connected";
    statusEl.className =
      "text-xs font-medium px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800";

    renderKpis(analysisData);
    renderOverloadBanner(analysisData);
    renderCollisionsPanel(analysisData);
    renderPrioritizedTasks(analysisData.prioritized_incomplete_tasks);
    renderCompletedTasks();
    renderStudyPlan(analysisData.study_plan, dailyLimit);
    renderCharts(analysisData, dailyLimit);
  } catch (err) {
    statusEl.textContent = "API Disconnected";
    statusEl.className =
      "text-xs font-medium px-2.5 py-1 rounded-full bg-red-100 text-red-800";
    showFeedback(
      `Could not reach FastAPI at ${API_BASE}. Make sure uvicorn is running.`,
      true
    );
  }
}

navButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.getAttribute("data-nav-view");
    if (target) setActiveView(target);
  });
});

applyDailyLimitBtn?.addEventListener("click", async () => {
  clearFeedback();
  const val = Number(dailyLimitInput?.value);
  if (!Number.isFinite(val) || val <= 0 || val > 24) {
    showFeedback("Daily study limit must be between 0.5 and 24 hours.", true);
    return;
  }
  showFeedback(`Updated daily study limit to ${val}h/day.`);
  await refreshDashboard();
});

dailyLimitInput?.addEventListener("change", async () => {
  const val = Number(dailyLimitInput?.value);
  if (Number.isFinite(val) && val > 0 && val <= 24) {
    await refreshDashboard();
  }
});

searchTaskInput?.addEventListener("input", () => {
  if (latestAnalysis) {
    renderPrioritizedTasks(latestAnalysis.prioritized_incomplete_tasks);
  }
});

filterPrioritySelect?.addEventListener("change", () => {
  if (latestAnalysis) {
    renderPrioritizedTasks(latestAnalysis.prioritized_incomplete_tasks);
  }
});

formEl.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearFeedback();

  const payload = {
    title: document.getElementById("title").value.trim(),
    subject: document.getElementById("subject").value.trim(),
    due_date: document.getElementById("due_date").value,
    importance: Number(document.getElementById("importance").value),
    effort_hours: Number(document.getElementById("effort_hours").value),
    completed: false,
  };

  try {
    const res = await fetch(`${API_BASE}/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (!res.ok) {
      const detail =
        typeof data.detail === "string"
          ? data.detail
          : "Validation failed. Check due date, importance (1-5), and effort hours.";
      throw new Error(detail);
    }

    formEl.reset();
    document.getElementById("importance").value = "3";
    document.getElementById("effort_hours").value = "2.0";
    document.getElementById("due_date").value = formatOffsetDate(2);
    showFeedback(`Added task "${data.title}".`);
    await refreshDashboard();
  } catch (err) {
    showFeedback(err.message || "Failed to add task.", true);
  }
});

loadSampleBtn.addEventListener("click", async () => {
  clearFeedback();
  loadSampleBtn.disabled = true;

  const sampleTasks = [
    {
      title: "Linear Algebra Midterm Review",
      subject: "Math",
      due_date: formatOffsetDate(2),
      importance: 5,
      effort_hours: 3.5,
      completed: false,
    },
    {
      title: "Organic Chemistry Lab Report",
      subject: "Chemistry",
      due_date: formatOffsetDate(2),
      importance: 4,
      effort_hours: 2.5,
      completed: false,
    },
    {
      title: "History Primary Source Essay",
      subject: "History",
      due_date: formatOffsetDate(2),
      importance: 3,
      effort_hours: 1.5,
      completed: false,
    },
    {
      title: "Data Structures Graph Problem Set",
      subject: "CS",
      due_date: formatOffsetDate(5),
      importance: 4,
      effort_hours: 4.0,
      completed: false,
    },
    {
      title: "Spanish Vocabulary Flashcards",
      subject: "Spanish",
      due_date: formatOffsetDate(-1),
      importance: 3,
      effort_hours: 1.0,
      completed: false,
    },
  ];

  try {
    for (const task of sampleTasks) {
      const res = await fetch(`${API_BASE}/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(task),
      });
      if (!res.ok) {
        throw new Error(`Failed creating sample task "${task.title}"`);
      }
    }
    showFeedback(
      "Loaded 5 sample tasks (including an overloaded due date and an overdue item)."
    );
    await refreshDashboard();
  } catch (err) {
    showFeedback(err.message || "Error loading sample data.", true);
  } finally {
    loadSampleBtn.disabled = false;
  }
});

toggleCompletedBtn.addEventListener("click", () => {
  showCompleted = !showCompleted;
  renderCompletedTasks();
});

document.addEventListener("click", async (event) => {
  const completeBtn = event.target.closest("[data-complete-id]");
  const reopenBtn = event.target.closest("[data-reopen-id]");
  const deleteBtn = event.target.closest("[data-delete-id]");

  try {
    if (completeBtn) {
      const id = completeBtn.getAttribute("data-complete-id");
      const res = await fetch(`${API_BASE}/tasks/${id}/complete`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ completed: true }),
      });
      if (!res.ok) throw new Error("Failed to mark task complete.");
      showFeedback("Task marked as completed.");
      await refreshDashboard();
    } else if (reopenBtn) {
      const id = reopenBtn.getAttribute("data-reopen-id");
      const res = await fetch(`${API_BASE}/tasks/${id}/complete`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ completed: false }),
      });
      if (!res.ok) throw new Error("Failed to reopen task.");
      showFeedback("Task reopened.");
      await refreshDashboard();
    } else if (deleteBtn) {
      const id = deleteBtn.getAttribute("data-delete-id");
      const res = await fetch(`${API_BASE}/tasks/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete task.");
      showFeedback("Task deleted.");
      await refreshDashboard();
    }
  } catch (err) {
    showFeedback(err.message || "Action failed.", true);
  }
});

if (dailyLimitInput) {
  dailyLimitInput.value = String(getSavedDailyLimit());
}
document.getElementById("due_date").value = formatOffsetDate(2);
setActiveView("dashboard");
refreshDashboard();
