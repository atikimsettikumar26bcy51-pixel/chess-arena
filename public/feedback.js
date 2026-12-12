
const feedbackForm = document.getElementById("feedbackForm");
const feedbackMessage = document.getElementById("feedbackMessage");
const feedbackStatus = document.getElementById("feedbackStatus");
const feedbackSubmit = document.getElementById("feedbackSubmit");

feedbackForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const message = feedbackMessage.value.trim();

  if (message.length < 5 || message.length > 1000) {
    feedbackStatus.textContent =
      "Please enter between 5 and 1000 characters.";
    return;
  }

  feedbackSubmit.disabled = true;
  feedbackStatus.textContent = "Submitting your report...";

  try {
    const response = await fetch("/api/feedback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        message,
        roomCode: localStorage.getItem("chessArenaRoom") || ""
      })
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.message || "Could not submit your report.");
    }

    feedbackForm.reset();
    feedbackStatus.textContent = data.message;
  } catch (error) {
    feedbackStatus.textContent = error.message;
  } finally {
    feedbackSubmit.disabled = false;
  }
});
