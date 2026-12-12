
const $ = (id) => document.getElementById(id);

const loginPanel = $("loginPanel");
const dashboard = $("dashboard");
const loginForm = $("loginForm");
const loginMessage = $("loginMessage");
const reportMessage = $("reportMessage");
const reportList = $("reportList");

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.message || "Something went wrong.");
  }

  return data;
}

function showDashboard() {
  loginPanel.classList.add("hidden");
  dashboard.classList.remove("hidden");
}

function showLogin() {
  dashboard.classList.add("hidden");
  loginPanel.classList.remove("hidden");
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function formatDate(value) {
  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? "Unknown date"
    : date.toLocaleString();
}

async function checkSession() {
  try {
    await api("/api/admin/session");
    showDashboard();
    await loadReports();
  } catch {
    showLogin();
  }
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const button = loginForm.querySelector("button");
  button.disabled = true;
  loginMessage.textContent = "Signing in...";

  try {
    await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({
        username: $("username").value,
        password: $("password").value
      })
    });

    loginForm.reset();
    loginMessage.textContent = "";
    showDashboard();
    await loadReports();
  } catch (error) {
    loginMessage.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

async function loadReports() {
  reportMessage.textContent = "Loading reports...";
  reportList.innerHTML = "";

  try {
    const status = $("filter").value;
    const data = await api(
      `/api/admin/feedback?status=${encodeURIComponent(status)}`
    );

    reportMessage.textContent =
      `${data.reports.length} report(s) found.`;

    if (!data.reports.length) {
      reportList.textContent = "No reports to display.";
      return;
    }

    for (const report of data.reports) {
      const card = document.createElement("article");
      card.className = "report-card";

      const statusText = report.resolved ? "RESOLVED" : "UNRESOLVED";
      const statusClass = report.resolved ? "resolved" : "";

      card.innerHTML = `
        <div class="report-top">
          <span class="report-date">
            ${escapeHTML(formatDate(report.created_at))}
          </span>
          <span class="report-status ${statusClass}">
            ${statusText}
          </span>
        </div>

        <p class="report-message">${escapeHTML(report.message)}</p>

        <p class="report-room">
          Room: ${escapeHTML(report.room_code || "Not provided")}
          · Report #${escapeHTML(report.id)}
        </p>

        <div class="report-actions">
          <button class="resolve-button">
            ${report.resolved ? "Mark unresolved" : "Mark resolved"}
          </button>
          <button class="delete-button">Delete</button>
        </div>
      `;

      const resolveButton = card.querySelector(".resolve-button");
      const deleteButton = card.querySelector(".delete-button");

      resolveButton.addEventListener("click", async () => {
        resolveButton.disabled = true;

        try {
          await api(`/api/admin/feedback/${report.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              resolved: !report.resolved
            })
          });

          await loadReports();
        } catch (error) {
          reportMessage.textContent = error.message;
          resolveButton.disabled = false;
        }
      });

      deleteButton.addEventListener("click", async () => {
        if (!confirm("Permanently delete this report?")) return;

        deleteButton.disabled = true;

        try {
          await api(`/api/admin/feedback/${report.id}`, {
            method: "DELETE"
          });

          await loadReports();
        } catch (error) {
          reportMessage.textContent = error.message;
          deleteButton.disabled = false;
        }
      });

      reportList.appendChild(card);
    }
  } catch (error) {
    reportMessage.textContent = error.message;

    if (error.message.toLowerCase().includes("log in")) {
      showLogin();
    }
  }
}

$("filter").addEventListener("change", loadReports);
$("refreshButton").addEventListener("click", loadReports);

$("logoutButton").addEventListener("click", async () => {
  try {
    await api("/api/admin/logout", { method: "POST" });
  } finally {
    showLogin();
    reportList.innerHTML = "";
    reportMessage.textContent = "";
  }
});

checkSession();
