import { Chess } from "https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm";

const socket = io();
const $ = (id) => document.getElementById(id);

const createButton = $("createRoomBtn");
const joinForm = $("joinRoomForm");
const roomInput = $("roomCode");
const statusMessage = $("statusMessage");
const gameSection = $("gameSection");
const boardElement = $("chessBoard");
const boardPanel = document.querySelector(".board-panel");

const roomCodeElement = $("activeRoomCode");
const turnStatus = $("turnStatus");
const gameMessage = $("gameMessage");
const moveHistory = $("moveHistory");

const whiteStatus = $("whitePlayerStatus");
const blackStatus = $("blackPlayerStatus");
const whiteClock = $("whiteClock");
const blackClock = $("blackClock");

const gameTimeSelect = $("gameTime");
const customTimerFields = $("customTimerFields");
const customMinutes = $("customMinutes");
const customIncrement = $("customIncrement");

const promotionModal = $("promotionModal");
const offerDrawBtn = $("offerDrawBtn");
const acceptDrawBtn = $("acceptDrawBtn");
const declineDrawBtn = $("declineDrawBtn");
const resignBtn = $("resignBtn");
const rematchBtn = $("rematchBtn");

const STORAGE_ROOM = "chessArenaRoom";
const STORAGE_TOKEN = "chessArenaPlayerToken";

let roomCode = null;
let playerColor = null;
let playerToken = null;
let chess = null;
let selectedSquare = null;
let legalMoves = [];
let lastMove = null;
let gameStarted = false;
let gameTimerSettings = null;
let currentTimerState = null;
let pendingPromotion = null;
let gameFinished = false;
let reconnecting = false;
let checkmateSoundPlayed = false;
let audioContext = null;
let woodenAudioUnlocked = false;

// Wooden chess-piece recording.
const woodenMoveSound = new Audio("/chess-pieces.mp3");
woodenMoveSound.preload = "auto";
woodenMoveSound.volume = 1;

// Unlock both MP3 and synthesized audio after the first user interaction.
function unlockAudio() {
  try {
    // Unlock the wooden MP3 recording.
    if (!woodenAudioUnlocked) {
      woodenMoveSound.muted = true;

      const unlockPromise = woodenMoveSound.play();

      if (unlockPromise) {
        unlockPromise
          .then(() => {
            woodenMoveSound.pause();
            woodenMoveSound.currentTime = 0;
            woodenMoveSound.muted = false;
            woodenAudioUnlocked = true;
          })
          .catch(() => {
            woodenMoveSound.muted = false;
          });
      }
    }

    // Unlock synthesized sounds.
    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;

    if (AudioContextClass) {
      if (!audioContext) {
        audioContext = new AudioContextClass();
      }

      if (audioContext.state === "suspended") {
        audioContext.resume().catch(() => {});
      }
    }
  } catch (error) {
    console.warn("Audio unlock failed:", error);
  }
}

document.addEventListener("pointerdown", unlockAudio);
document.addEventListener("keydown", unlockAudio);

// Play the actual wooden chess-piece recording.
function playWoodenMoveSound() {
  try {
    woodenMoveSound.pause();
    woodenMoveSound.currentTime = 0;
    woodenMoveSound.muted = false;

    const playPromise = woodenMoveSound.play();

    if (playPromise) {
      playPromise.catch((error) => {
        console.warn("Wooden move sound could not play:", error);
      });
    }
  } catch (error) {
    console.warn("Wooden sound unavailable:", error);
  }
}

// Original synthesized chess sound effects.
function playTone(frequency, duration, volume = 0.08, type = "sine") {
  try {
    if (!audioContext || audioContext.state !== "running") return;

    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    const startTime = audioContext.currentTime;

    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(
      volume,
      startTime + 0.015
    );
    gain.gain.exponentialRampToValueAtTime(
      0.0001,
      startTime + duration
    );

    oscillator.connect(gain);
    gain.connect(audioContext.destination);

    oscillator.start(startTime);
    oscillator.stop(startTime + duration + 0.02);
  } catch {
    // Sound must never interrupt the game.
  }
}

function playMoveSound() {
  playWoodenMoveSound();
}

function playCaptureSound() {
  playTone(230, 0.13, 0.075, "triangle");
}

function playCheckSound() {
  playTone(880, 0.16, 0.07, "sine");

  if (!audioContext || audioContext.state !== "running") return;

  const startTime = audioContext.currentTime + 0.19;

  try {
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(880, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(0.07, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.13);

    oscillator.connect(gain);
    gain.connect(audioContext.destination);

    oscillator.start(startTime);
    oscillator.stop(startTime + 0.15);
  } catch {
    // Ignore audio errors.
  }
}

function playCheckmateSound() {
  try {
    if (!audioContext || audioContext.state !== "running") return;

    const notes = [523.25, 659.25, 783.99];
    const startTime = audioContext.currentTime;

    notes.forEach((frequency, index) => {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const noteStart = startTime + index * 0.16;

      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, noteStart);

      gain.gain.setValueAtTime(0.0001, noteStart);
      gain.gain.exponentialRampToValueAtTime(0.13, noteStart + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, noteStart + 0.28);

      oscillator.connect(gain);
      gain.connect(audioContext.destination);

      oscillator.start(noteStart);
      oscillator.stop(noteStart + 0.3);
    });
  } catch {
    // Ignore audio errors.
  }
}

// Checkmate highlighting.
function addCheckmateStyles() {
  if ($("checkmateHighlightStyles")) return;

  const style = document.createElement("style");
  style.id = "checkmateHighlightStyles";

  style.textContent = `
    .square.checkmate-king {
      background: #c62828 !important;
      box-shadow:
        inset 0 0 0 4px #ff5252,
        inset 0 0 22px rgba(255, 0, 0, 0.65),
        0 0 12px rgba(255, 0, 0, 0.45);
      position: relative;
      z-index: 2;
    }

    .square.checkmate-king .piece {
      filter: drop-shadow(0 0 5px #ff0000)
              drop-shadow(0 0 9px #ff4444);
    }

    .square.checkmating-piece {
      background: #1565c0 !important;
      box-shadow:
        inset 0 0 0 4px #42a5f5,
        inset 0 0 22px rgba(0, 120, 255, 0.65),
        0 0 12px rgba(0, 120, 255, 0.55);
      position: relative;
      z-index: 2;
    }

    .square.checkmating-piece .piece {
      filter: drop-shadow(0 0 5px #2196f3)
              drop-shadow(0 0 9px #42a5f5);
    }
  `;

  document.head.appendChild(style);
}

addCheckmateStyles();

function getCheckmatedKingSquare() {
  if (!chess || !chess.isCheckmate()) return null;

  const matedColor = chess.turn();

  for (const row of chess.board()) {
    for (const piece of row) {
      if (
        piece &&
        piece.type === "k" &&
        piece.color === matedColor
      ) {
        return piece.square;
      }
    }
  }

  return null;
}

function getCheckmatingPieceSquare() {
  if (!chess || !chess.isCheckmate()) return null;

  const history = chess.history({ verbose: true });

  if (!history.length) return null;

  return history[history.length - 1].to;
}

function createActionButton(id, text, className, afterElement) {
  let button = $(id);

  if (!button) {
    button = document.createElement("button");
    button.id = id;
    button.type = "button";
    button.textContent = text;
    button.className = `${className} hidden`;
    afterElement.insertAdjacentElement("afterend", button);
  }

  return button;
}

const acceptRematchBtn = createActionButton(
  "acceptRematchBtn",
  "Accept rematch",
  "primary-button",
  rematchBtn
);

const declineRematchBtn = createActionButton(
  "declineRematchBtn",
  "Decline rematch",
  "secondary-button",
  acceptRematchBtn
);

const confirmResignBtn = createActionButton(
  "confirmResignBtn",
  "Yes, resign",
  "danger-button",
  resignBtn
);

const cancelResignBtn = createActionButton(
  "cancelResignBtn",
  "Cancel",
  "secondary-button",
  confirmResignBtn
);

// Player session.
function getPlayerToken() {
  if (playerToken) return playerToken;

  playerToken = crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

  return playerToken;
}

function saveSession(code, token) {
  localStorage.setItem(STORAGE_ROOM, code);
  localStorage.setItem(STORAGE_TOKEN, token);
}

function clearSession() {
  localStorage.removeItem(STORAGE_ROOM);
  localStorage.removeItem(STORAGE_TOKEN);
  playerToken = null;
}

function showMessage(message) {
  statusMessage.textContent = message;
}

function setGameStatus(message) {
  turnStatus.textContent = message;
}

// Timer display.
function formatClockTime(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));

  return (
    String(Math.floor(totalSeconds / 60)).padStart(2, "0") +
    ":" +
    String(totalSeconds % 60).padStart(2, "0")
  );
}

function updateClocks(timer) {
  if (!timer || !gameTimerSettings) return;

  currentTimerState = timer;

  if (gameTimerSettings.initialTime === 0) {
    whiteClock.textContent = "∞";
    blackClock.textContent = "∞";
  } else {
    whiteClock.textContent = formatClockTime(timer.whiteMs);
    blackClock.textContent = formatClockTime(timer.blackMs);
  }

  whiteClock.classList.toggle(
    "active-clock",
    timer.activeColor === "white" && timer.isRunning
  );

  blackClock.classList.toggle(
    "active-clock",
    timer.activeColor === "black" && timer.isRunning
  );
}

function updatePlayerLabels() {
  if (playerColor === "white") {
    whiteStatus.textContent = "You are playing White";
    blackStatus.textContent = "Opponent (Black)";
  } else if (playerColor === "black") {
    whiteStatus.textContent = "Opponent (White)";
    blackStatus.textContent = "You are playing Black";
  }
}

function updatePlayerPanelLayout() {
  boardPanel.classList.toggle("black-view", playerColor === "black");
}

function hideDrawResponseButtons() {
  acceptDrawBtn.classList.add("hidden");
  declineDrawBtn.classList.add("hidden");
  acceptDrawBtn.disabled = false;
  declineDrawBtn.disabled = false;
}

function hideRematchResponseButtons() {
  acceptRematchBtn.classList.add("hidden");
  declineRematchBtn.classList.add("hidden");
  acceptRematchBtn.disabled = false;
  declineRematchBtn.disabled = false;
}

function hideResignConfirmation() {
  confirmResignBtn.classList.add("hidden");
  cancelResignBtn.classList.add("hidden");
  confirmResignBtn.disabled = false;
  cancelResignBtn.disabled = false;
}

// Enter or restore a match.
function openGame(result, isReconnection = false) {
  roomCode = result.roomCode;
  playerColor = result.color;
  gameTimerSettings = result.timerSettings;
  currentTimerState = result.game.timer;

  chess = new Chess();
  chess.load(result.game.fen);

  selectedSquare = null;
  legalMoves = [];
  lastMove = result.game.lastMove || null;

  gameFinished = Boolean(result.game.result);
  checkmateSoundPlayed = result.game.result?.type === "checkmate";
  reconnecting = isReconnection;

  saveSession(roomCode, getPlayerToken());

  roomCodeElement.textContent = roomCode;
  gameSection.classList.remove("hidden");

  rematchBtn.classList.toggle("hidden", !gameFinished);
  rematchBtn.disabled = false;

  hideDrawResponseButtons();
  hideRematchResponseButtons();
  hideResignConfirmation();

  resignBtn.disabled = gameFinished;
  offerDrawBtn.disabled = gameFinished;

  updatePlayerLabels();
  updatePlayerPanelLayout();

  gameStarted = isReconnection || playerColor === "black";

  if (gameFinished) {
    updateGameStatus(result.game.result);
  } else {
    setGameStatus(
      gameStarted
        ? chess.turn() === "w" ? "White's turn" : "Black's turn"
        : "Waiting for opponent"
    );

    gameMessage.textContent = isReconnection
      ? "Reconnected! Your match has been restored."
      : playerColor === "white"
        ? "Share your room code with a friend."
        : "Connected. The match is ready!";
  }

  updateClocks(result.game.timer);
  renderBoard();
  updateHistory(result.game.history || []);

  if (isReconnection) {
    showMessage("Successfully reconnected to your match.");
  }

  gameSection.scrollIntoView({ behavior: "smooth" });
}

// Timer settings.
function getSelectedTimerSettings() {
  const selectedTime = gameTimeSelect.value;

  if (selectedTime === "custom") {
    const minutes = Number(customMinutes.value);
    const increment = Number(customIncrement.value);

    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) {
      showMessage("Choose a starting time between 1 and 180 minutes.");
      return null;
    }

    if (!Number.isInteger(increment) || increment < 0 || increment > 60) {
      showMessage("Choose an increment between 0 and 60 seconds.");
      return null;
    }

    return { initialTime: minutes * 60, increment };
  }

  const [initialTime, increment] = selectedTime.split("|").map(Number);

  if (!Number.isInteger(initialTime) || !Number.isInteger(increment)) {
    showMessage("Invalid time control.");
    return null;
  }

  return { initialTime, increment };
}

// CREATE ROOM.
createButton.addEventListener("click", () => {
  if (!socket.connected) {
    showMessage("Connecting to server. Please wait...");
    return;
  }

  const timerSettings = getSelectedTimerSettings();
  if (!timerSettings) return;

  const token = getPlayerToken();

  createButton.disabled = true;
  showMessage("Creating your room...");

  socket.emit(
    "createRoom",
    { settings: timerSettings, playerToken: token },
    (result) => {
      createButton.disabled = false;

      if (!result || !result.success) {
        showMessage(result?.message || "Could not create room.");
        return;
      }

      openGame(result);
      showMessage("Room created successfully!");
    }
  );
});

// JOIN ROOM.
joinForm.addEventListener("submit", (event) => {
  event.preventDefault();

  const code = roomInput.value.trim().toUpperCase();

  if (code.length !== 6) {
    showMessage("Please enter a valid six-character room code.");
    return;
  }

  if (!socket.connected) {
    showMessage("Connecting to server. Please wait...");
    return;
  }

  const token = getPlayerToken();

  showMessage("Joining room...");

  socket.emit(
    "joinRoom",
    { roomCode: code, playerToken: token },
    (result) => {
      if (!result || !result.success) {
        showMessage(result?.message || "Could not join room.");
        return;
      }

      openGame(result);
      showMessage("You joined the match!");
    }
  );
});

// CHESSBOARD.
function renderBoard() {
  if (!chess) return;

  boardElement.innerHTML = "";

  const checkmatedKingSquare = getCheckmatedKingSquare();
  const checkmatingPieceSquare = getCheckmatingPieceSquare();

  const files = playerColor === "black"
    ? ["h", "g", "f", "e", "d", "c", "b", "a"]
    : ["a", "b", "c", "d", "e", "f", "g", "h"];

  const ranks = playerColor === "black"
    ? [1, 2, 3, 4, 5, 6, 7, 8]
    : [8, 7, 6, 5, 4, 3, 2, 1];

  for (const rank of ranks) {
    for (const file of files) {
      const squareName = file + rank;
      const piece = chess.get(squareName);
      const square = document.createElement("div");

      square.className = "square";

      const fileNumber = file.charCodeAt(0) - 97;

      square.classList.add(
        (fileNumber + rank) % 2 === 0 ? "light" : "dark"
      );

      square.dataset.square = squareName;

      if (
        lastMove &&
        (squareName === lastMove.from || squareName === lastMove.to)
      ) {
        square.classList.add("last-move");
      }

      if (squareName === checkmatedKingSquare) {
        square.classList.add("checkmate-king");
      }

      if (squareName === checkmatingPieceSquare) {
        square.classList.add("checkmating-piece");
      }

      if (selectedSquare === squareName) {
        square.classList.add("selected");
      }

      if (legalMoves.some(move => move.to === squareName)) {
        square.classList.add("legal");
      }

      if (piece) {
        const pieceElement = document.createElement("img");

        pieceElement.className = "piece";
        pieceElement.src = `/pieces/${piece.color}${piece.type}.svg`;
        pieceElement.alt =
          `${piece.color === "w" ? "White" : "Black"} ${piece.type}`;

        square.appendChild(pieceElement);
      }

      square.addEventListener("click", () => handleSquareClick(squareName));

      boardElement.appendChild(square);
    }
  }
}

function handleSquareClick(squareName) {
  if (!chess || chess.isGameOver() || !gameStarted || gameFinished) return;

  const myTurn = playerColor === "white" ? "w" : "b";

  if (chess.turn() !== myTurn) {
    gameMessage.textContent = "Wait for your opponent's move.";
    return;
  }

  const clickedPiece = chess.get(squareName);

  if (selectedSquare) {
    const possibleMove = legalMoves.find(move => move.to === squareName);

    if (possibleMove) {
      if (possibleMove.promotion) {
        pendingPromotion = {
          from: selectedSquare,
          to: squareName
        };

        promotionModal.classList.remove("hidden");
      } else {
        sendMove(selectedSquare, squareName);
      }

      return;
    }
  }

  if (clickedPiece && clickedPiece.color === myTurn) {
    selectedSquare = squareName;
    legalMoves = chess.moves({
      square: squareName,
      verbose: true
    });

    renderBoard();
  } else {
    selectedSquare = null;
    legalMoves = [];
    renderBoard();
  }
}

// PAWN PROMOTION.
document.querySelectorAll("[data-promotion]").forEach(button => {
  button.addEventListener("click", () => {
    if (!pendingPromotion) return;

    const { from, to } = pendingPromotion;
    const promotion = button.dataset.promotion;

    pendingPromotion = null;
    promotionModal.classList.add("hidden");

    sendMove(from, to, promotion);
  });
});

function sendMove(from, to, promotion = "q") {
  socket.emit(
    "makeMove",
    { roomCode, from, to, promotion },
    (result) => {
      if (!result || !result.success) {
        gameMessage.textContent =
          result?.message || "Move could not be made.";

        return;
      }

      applyGameState(result.game);
    }
  );
}

// APPLY SERVER GAME STATE.
function applyGameState(state) {
  if (!chess || !state) return;

  const previousFen = chess.fen();
  const isNewPosition = state.fen !== previousFen;

  let wasCapture = false;

  if (isNewPosition && state.lastMove) {
    const fromPiece = chess.get(state.lastMove.from);
    const targetPiece = chess.get(state.lastMove.to);

    const isEnPassant =
      fromPiece?.type === "p" &&
      state.lastMove.from[0] !== state.lastMove.to[0] &&
      !targetPiece;

    wasCapture = Boolean(targetPiece) || isEnPassant;
  }

  chess.load(state.fen);

  if (isNewPosition) {
    playMoveSound();

    if (wasCapture) {
      playCaptureSound();
    }
  }

  lastMove = state.lastMove || null;

  selectedSquare = null;
  legalMoves = [];
  gameStarted = true;

  renderBoard();
  updateHistory(state.history || []);
  updateGameStatus(state.result);
  updateClocks(state.timer);

  if (
    isNewPosition &&
    chess.isCheck() &&
    !chess.isCheckmate()
  ) {
    playCheckSound();
  }
}

// MOVE HISTORY.
function updateHistory(history) {
  moveHistory.innerHTML = "";

  moveHistory.style.listStyle = "none";
  moveHistory.style.padding = "0";
  moveHistory.style.margin = "0";

  const header = document.createElement("li");

  header.style.display = "grid";
  header.style.gridTemplateColumns = "38px minmax(0, 1fr) minmax(0, 1fr)";
  header.style.gap = "8px";
  header.style.padding = "8px 10px";
  header.style.fontWeight = "700";
  header.style.borderBottom = "1px solid rgba(255,255,255,0.12)";
  header.style.position = "sticky";
  header.style.top = "0";
  header.style.background = "var(--panel, #191e2b)";
  header.style.zIndex = "1";

  const numberHeading = document.createElement("span");
  const whiteHeading = document.createElement("span");
  const blackHeading = document.createElement("span");

  numberHeading.textContent = "#";
  whiteHeading.textContent = "White";
  blackHeading.textContent = "Black";

  header.append(numberHeading, whiteHeading, blackHeading);
  moveHistory.appendChild(header);

  for (let i = 0; i < history.length; i += 2) {
    const row = document.createElement("li");

    row.style.display = "grid";
    row.style.gridTemplateColumns = "38px minmax(0, 1fr) minmax(0, 1fr)";
    row.style.gap = "8px";
    row.style.padding = "7px 10px";
    row.style.borderBottom = "1px solid rgba(255,255,255,0.06)";
    row.style.alignItems = "center";

    const number = document.createElement("span");
    const whiteMove = document.createElement("span");
    const blackMove = document.createElement("span");

    number.textContent = `${Math.floor(i / 2) + 1}.`;
    whiteMove.textContent = history[i];
    blackMove.textContent = history[i + 1] || "—";

    row.append(number, whiteMove, blackMove);
    moveHistory.appendChild(row);
  }

  moveHistory.scrollTop = moveHistory.scrollHeight;
}

// GAME ENDING.
function finishGame(title, message) {
  const wasAlreadyFinished = gameFinished;

  gameFinished = true;
  gameStarted = false;
  pendingPromotion = null;

  promotionModal.classList.add("hidden");

  selectedSquare = null;
  legalMoves = [];

  setGameStatus(title);
  gameMessage.textContent = message;

  rematchBtn.classList.remove("hidden");
  rematchBtn.disabled = false;

  hideRematchResponseButtons();
  hideResignConfirmation();

  resignBtn.disabled = true;
  offerDrawBtn.disabled = true;

  hideDrawResponseButtons();

  if (
    title === "Checkmate!" &&
    !wasAlreadyFinished &&
    !checkmateSoundPlayed
  ) {
    checkmateSoundPlayed = true;
    playCheckmateSound();
  }
}

function updateGameStatus(serverResult = null) {
  if (!chess) return;

  if (serverResult) {
    if (serverResult.type === "resignation") {
      finishGame("Game over", serverResult.message);
      return;
    }

    if (serverResult.type === "agreement") {
      finishGame("Draw agreed", serverResult.message);
      return;
    }

    if (serverResult.type === "timeout") {
      finishGame("Time expired", serverResult.message);
      return;
    }

    if (serverResult.type === "draw") {
      finishGame("Draw", serverResult.message);
      return;
    }

    if (serverResult.type === "checkmate") {
      finishGame("Checkmate!", serverResult.message);
      return;
    }
  }

  if (chess.isCheckmate()) {
    finishGame(
      "Checkmate!",
      `${chess.turn() === "w" ? "Black" : "White"} wins!`
    );

    return;
  }

  if (chess.isStalemate()) {
    finishGame("Stalemate", "The game ends in a draw.");
    return;
  }

  if (chess.isDraw()) {
    finishGame("Draw", "The game ends in a draw.");
    return;
  }

  setGameStatus(
    chess.isCheck()
      ? "Check!"
      : chess.turn() === "w" ? "White's turn" : "Black's turn"
  );

  gameMessage.textContent =
    chess.turn() === (playerColor === "white" ? "w" : "b")
      ? "It is your turn. Make your move."
      : "Waiting for your opponent's move.";
}

// SOCKET EVENTS.
socket.on("playerJoined", () => {
  gameStarted = true;

  updatePlayerLabels();
  updatePlayerPanelLayout();

  gameMessage.textContent =
    "Both players are connected. Start playing!";

  updateGameStatus();
});

socket.on("gameUpdated", (state) => {
  if (!chess || !roomCode) return;

  applyGameState(state);
});

socket.on("timerUpdated", updateClocks);

socket.on("gameEnded", (result) => {
  if (result) updateGameStatus(result);
});

// DRAW OFFER.
socket.on("drawOffered", () => {
  if (gameFinished) return;

  acceptDrawBtn.classList.remove("hidden");
  declineDrawBtn.classList.remove("hidden");

  gameMessage.textContent =
    "Your opponent has offered a draw. Accept or decline the offer.";
});

socket.on("drawDeclined", () => {
  hideDrawResponseButtons();
  gameMessage.textContent = "Your draw offer was declined.";
  offerDrawBtn.disabled = false;
});

acceptDrawBtn.addEventListener("click", () => {
  if (!roomCode || gameFinished) return;

  acceptDrawBtn.disabled = true;
  declineDrawBtn.disabled = true;

  socket.emit(
    "respondDraw",
    { roomCode, accepted: true },
    (result) => {
      if (!result?.success) {
        gameMessage.textContent =
          result?.message || "Could not accept the draw offer.";

        acceptDrawBtn.disabled = false;
        declineDrawBtn.disabled = false;
        return;
      }

      hideDrawResponseButtons();
      gameMessage.textContent = "You accepted the draw offer.";
    }
  );
});

declineDrawBtn.addEventListener("click", () => {
  if (!roomCode || gameFinished) return;

  acceptDrawBtn.disabled = true;
  declineDrawBtn.disabled = true;

  socket.emit(
    "respondDraw",
    { roomCode, accepted: false },
    (result) => {
      if (!result?.success) {
        gameMessage.textContent =
          result?.message || "Could not decline the draw offer.";

        acceptDrawBtn.disabled = false;
        declineDrawBtn.disabled = false;
        return;
      }

      hideDrawResponseButtons();
      gameMessage.textContent = "You declined the draw offer.";
    }
  );
});

// REMATCH.
socket.on("rematchRequest", () => {
  if (!roomCode || !gameFinished) return;

  acceptRematchBtn.classList.remove("hidden");
  declineRematchBtn.classList.remove("hidden");

  gameMessage.textContent =
    "Your opponent wants another game. Would you like to play again?";
});

acceptRematchBtn.addEventListener("click", () => {
  if (!roomCode || !gameFinished) return;

  acceptRematchBtn.disabled = true;
  declineRematchBtn.disabled = true;

  socket.emit(
    "respondRematch",
    { roomCode, accepted: true },
    (result) => {
      if (!result?.success) {
        gameMessage.textContent =
          result?.message || "Could not accept the rematch.";

        acceptRematchBtn.disabled = false;
        declineRematchBtn.disabled = false;
        return;
      }

      gameMessage.textContent =
        "Rematch accepted. Starting the new game...";
    }
  );
});

declineRematchBtn.addEventListener("click", () => {
  if (!roomCode || !gameFinished) return;

  acceptRematchBtn.disabled = true;
  declineRematchBtn.disabled = true;

  socket.emit(
    "respondRematch",
    { roomCode, accepted: false },
    (result) => {
      if (!result?.success) {
        gameMessage.textContent =
          result?.message || "Could not decline the rematch.";

        acceptRematchBtn.disabled = false;
        declineRematchBtn.disabled = false;
        return;
      }

      hideRematchResponseButtons();
      gameMessage.textContent = "You declined the rematch.";
    }
  );
});

socket.on("rematchDeclined", () => {
  hideRematchResponseButtons();

  gameMessage.textContent = "Your opponent declined the rematch.";
  rematchBtn.disabled = false;
});

socket.on("rematchStarted", (state) => {
  chess = new Chess();
  chess.load(state.fen);

  lastMove = null;
  selectedSquare = null;
  legalMoves = [];

  gameFinished = false;
  gameStarted = true;
  checkmateSoundPlayed = false;

  resignBtn.disabled = false;
  offerDrawBtn.disabled = false;
  rematchBtn.disabled = false;
  rematchBtn.classList.add("hidden");

  hideDrawResponseButtons();
  hideRematchResponseButtons();
  hideResignConfirmation();

  updateClocks(state.timer);
  renderBoard();
  updateHistory(state.history || []);

  setGameStatus("White's turn");
  gameMessage.textContent = "Rematch started. Good luck!";
});

// OPPONENT CONNECTION STATUS.
socket.on("opponentLeft", (data) => {
  gameStarted = false;
  gameMessage.textContent = data.message;
  setGameStatus("Opponent left");
});

socket.on("opponentDisconnected", (data) => {
  gameStarted = false;
  gameMessage.textContent = data.message;
  setGameStatus("Opponent disconnected");
});

socket.on("opponentReconnected", (data) => {
  gameStarted = true;

  gameMessage.textContent =
    data.message || "Your opponent reconnected.";

  updateGameStatus();
});

// RECONNECTION.
socket.on("connect", () => {
  showMessage("Connected to ChessArena server.");

  const savedRoom =
    roomCode || localStorage.getItem(STORAGE_ROOM);

  const savedToken =
    playerToken || localStorage.getItem(STORAGE_TOKEN);

  if (!savedRoom || !savedToken) return;

  playerToken = savedToken;
  reconnecting = true;
  gameStarted = false;

  showMessage("Reconnecting to your previous match...");

  if (!gameSection.classList.contains("hidden")) {
    gameMessage.textContent =
      "Connection restored. Rejoining your match...";

    setGameStatus("Reconnecting...");
  }

  socket.emit(
    "rejoinRoom",
    { roomCode: savedRoom, playerToken: savedToken },
    (result) => {
      if (!result?.success) {
        clearSession();

        roomCode = null;
        playerColor = null;
        chess = null;
        gameStarted = false;
        gameFinished = false;
        reconnecting = false;

        gameSection.classList.add("hidden");

        showMessage(
          result?.message ||
          "Your previous match is no longer available."
        );

        return;
      }

      openGame(result, true);
    }
  );
});

socket.on("disconnect", () => {
  showMessage("Connection lost. Trying to reconnect...");

  gameStarted = false;

  if (roomCode) {
    gameMessage.textContent =
      "Connection lost. Your match is saved temporarily. Reconnecting...";

    setGameStatus("Reconnecting...");
  }
});

socket.on("connect_error", () => {
  showMessage("Unable to connect to ChessArena. Retrying...");
});

// COPY ROOM CODE.
$("copyRoomBtn").addEventListener("click", async () => {
  if (!roomCode) return;

  try {
    await navigator.clipboard.writeText(roomCode);
    $("copyRoomBtn").textContent = "Copied!";
  } catch {
    gameMessage.textContent =
      "Please copy the room code manually: " + roomCode;
  }
});

// OFFER DRAW.
offerDrawBtn.addEventListener("click", () => {
  if (!roomCode || gameFinished) return;

  offerDrawBtn.disabled = true;

  socket.emit("offerDraw", roomCode, (result) => {
    if (result?.success) {
      gameMessage.textContent =
        "Draw offer sent. Waiting for your opponent...";
    } else {
      gameMessage.textContent =
        result?.message || "Could not offer a draw.";

      offerDrawBtn.disabled = false;
    }
  });
});

// RESIGNATION CONFIRMATION.
resignBtn.addEventListener("click", () => {
  if (!roomCode || gameFinished) return;

  confirmResignBtn.classList.remove("hidden");
  cancelResignBtn.classList.remove("hidden");

  gameMessage.textContent = "Are you sure you want to resign?";
});

cancelResignBtn.addEventListener("click", () => {
  hideResignConfirmation();
  gameMessage.textContent = "Resignation cancelled.";
});

confirmResignBtn.addEventListener("click", () => {
  if (!roomCode || gameFinished) return;

  confirmResignBtn.disabled = true;
  cancelResignBtn.disabled = true;

  socket.emit("resign", roomCode, (result) => {
    hideResignConfirmation();

    if (!result?.success) {
      gameMessage.textContent =
        result?.message || "Could not resign.";
    }
  });
});

// REQUEST REMATCH.
rematchBtn.addEventListener("click", () => {
  if (!roomCode || !gameFinished) return;

  rematchBtn.disabled = true;

  socket.emit("rematchRequest", roomCode, (result) => {
    if (!result?.success) {
      rematchBtn.disabled = false;

      gameMessage.textContent =
        result?.message || "Could not request a rematch.";

      return;
    }

    gameMessage.textContent =
      "Rematch request sent. Waiting for your opponent to respond...";
  });
});

// LEAVE ROOM.
$("leaveRoomBtn").addEventListener("click", () => {
  if (roomCode && socket.connected) {
    socket.emit("leaveRoom", roomCode);
  }

  clearSession();

  roomCode = null;
  playerColor = null;
  chess = null;
  lastMove = null;

  gameStarted = false;
  gameFinished = false;
  checkmateSoundPlayed = false;

  gameTimerSettings = null;
  currentTimerState = null;

  selectedSquare = null;
  legalMoves = [];
  pendingPromotion = null;
  reconnecting = false;

  promotionModal.classList.add("hidden");
  boardPanel.classList.remove("black-view");

  resignBtn.disabled = false;
  offerDrawBtn.disabled = false;
  rematchBtn.disabled = false;
  rematchBtn.classList.add("hidden");

  hideDrawResponseButtons();
  hideRematchResponseButtons();
  hideResignConfirmation();

  whiteClock.textContent = "05:00";
  blackClock.textContent = "05:00";

  whiteClock.classList.remove("active-clock");
  blackClock.classList.remove("active-clock");

  gameSection.classList.add("hidden");

  showMessage("You left the match.");
});

// CUSTOM TIMER VISIBILITY.
gameTimeSelect.addEventListener("change", () => {
  customTimerFields.hidden = gameTimeSelect.value !== "custom";
});
