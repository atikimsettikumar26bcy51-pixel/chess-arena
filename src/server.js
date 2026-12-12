const path = require("path");
const feedbackRouter = require("./feedback");
const express = require("express");
const http = require("http");
const crypto = require("crypto");
const { Server } = require("socket.io");
const { Chess } = require("chess.js");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const RECONNECT_GRACE_MS = 60_000;

app.use(express.static(path.join(__dirname, "..", "public")));
app.use("/api", feedbackRouter);

const rooms = new Map();

function generateRoomCode() {
  const characters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;

  do {
    code = "";

    for (let i = 0; i < 6; i++) {
      code += characters[crypto.randomInt(characters.length)];
    }
  } while (rooms.has(code));

  return code;
}

function validateTimerSettings(settings) {
  if (!settings) return null;

  const initialTime = Number(settings.initialTime);
  const increment = Number(settings.increment);

  if (
    !Number.isInteger(initialTime) ||
    !Number.isInteger(increment) ||
    initialTime < 0 ||
    initialTime > 10800 ||
    increment < 0 ||
    increment > 60 ||
    (initialTime === 0 && increment !== 0)
  ) {
    return null;
  }

  return { initialTime, increment };
}

function validToken(token) {
  return (
    typeof token === "string" &&
    token.length >= 16 &&
    token.length <= 128
  );
}

function getTimerState(room) {
  const timer = room.timer;

  let whiteMs = timer.whiteMs;
  let blackMs = timer.blackMs;

  if (timer.isRunning && timer.turnStartedAt !== null) {
    const elapsed = Date.now() - timer.turnStartedAt;

    if (timer.activeColor === "white") whiteMs -= elapsed;
    if (timer.activeColor === "black") blackMs -= elapsed;
  }

  return {
    whiteMs: Math.max(0, whiteMs),
    blackMs: Math.max(0, blackMs),
    activeColor: timer.activeColor,
    isRunning: timer.isRunning,
    timedOut: timer.timedOut,
    winner: timer.winner
  };
}

function getRoomState(room) {
  return {
    fen: room.game.fen(),
    turn: room.game.turn(),
    history: room.game.history(),
    lastMove: room.lastMove,
    result: room.result,
    isGameOver: room.game.isGameOver(),
    isCheck: room.game.isCheck(),
    isCheckmate: room.game.isCheckmate(),
    isDraw: room.game.isDraw(),
    isStalemate: room.game.isStalemate(),
    timer: getTimerState(room)
  };
}

function stopTimer(room) {
  room.timer.isRunning = false;
  room.timer.activeColor = null;
  room.timer.turnStartedAt = null;
}

function pauseTimer(room) {
  const timer = room.timer;

  if (timer.isRunning && timer.turnStartedAt !== null) {
    const elapsed = Date.now() - timer.turnStartedAt;

    if (timer.activeColor === "white") {
      timer.whiteMs -= elapsed;
    } else if (timer.activeColor === "black") {
      timer.blackMs -= elapsed;
    }
  }

  timer.whiteMs = Math.max(0, timer.whiteMs);
  timer.blackMs = Math.max(0, timer.blackMs);

  stopTimer(room);
}

function startTimer(room) {
  if (
    room.result ||
    room.game.isGameOver() ||
    room.timer.timedOut ||
    !room.white ||
    !room.black ||
    room.timerSettings.initialTime === 0
  ) {
    stopTimer(room);
    return;
  }

  if (room.timer.whiteMs <= 0 || room.timer.blackMs <= 0) {
    stopTimer(room);
    return;
  }

  room.timer.activeColor =
    room.game.turn() === "w" ? "white" : "black";

  room.timer.turnStartedAt = Date.now();
  room.timer.isRunning = true;
}

function handleTimeout(code, room) {
  const timer = room.timer;

  if (!timer.isRunning || timer.turnStartedAt === null) {
    return false;
  }

  const elapsed = Date.now() - timer.turnStartedAt;
  const expiredColor = timer.activeColor;

  if (expiredColor === "white") {
    timer.whiteMs -= elapsed;
  } else if (expiredColor === "black") {
    timer.blackMs -= elapsed;
  }

  timer.turnStartedAt = Date.now();

  const remainingTime =
    expiredColor === "white" ? timer.whiteMs : timer.blackMs;

  if (remainingTime > 0) return false;

  timer.whiteMs = Math.max(0, timer.whiteMs);
  timer.blackMs = Math.max(0, timer.blackMs);

  stopTimer(room);

  timer.timedOut = true;
  timer.winner = expiredColor === "white" ? "black" : "white";

  room.result = {
    type: "timeout",
    winner: timer.winner,
    message: `${timer.winner === "white" ? "White" : "Black"} wins on time!`
  };

  room.drawOffer = null;
  room.rematchRequester = null;

  io.to(code).emit("timerUpdated", getTimerState(room));
  io.to(code).emit("gameEnded", room.result);

  console.log(`Room ${code}: ${expiredColor} ran out of time.`);

  return true;
}

function getOpponent(room, socketId) {
  return room.white === socketId ? room.black : room.white;
}

function getPlayerColor(room, socketId) {
  if (room.white === socketId) return "white";
  if (room.black === socketId) return "black";

  return null;
}

function clearPendingOffers(room, movingSocketId) {
  if (room.drawOffer) {
    const offerer = room.drawOffer;

    room.drawOffer = null;

    if (offerer !== movingSocketId) {
      io.to(offerer).emit("drawDeclined");
    }
  }

  if (room.rematchRequester) {
    const requester = room.rematchRequester;

    room.rematchRequester = null;

    if (requester !== movingSocketId) {
      io.to(requester).emit("rematchDeclined");
    }
  }
}

function resetRoomForRematch(room) {
  room.game = new Chess();
  room.lastMove = null;
  room.result = null;
  room.drawOffer = null;
  room.rematchRequester = null;

  room.timer.whiteMs = room.timerSettings.initialTime * 1000;
  room.timer.blackMs = room.timerSettings.initialTime * 1000;

  room.timer.timedOut = false;
  room.timer.winner = null;

  stopTimer(room);
  startTimer(room);
}

function deleteRoom(code) {
  const room = rooms.get(code);

  if (!room) return;

  if (room.whiteCleanupTimeout) {
    clearTimeout(room.whiteCleanupTimeout);
  }

  if (room.blackCleanupTimeout) {
    clearTimeout(room.blackCleanupTimeout);
  }

  rooms.delete(code);
}

io.on("connection", (socket) => {
  console.log("Player connected:", socket.id);

  // RECONNECT
  socket.on("rejoinRoom", (data, callback) => {
    if (typeof callback !== "function") return;

    const code = String(data?.roomCode || "").trim().toUpperCase();
    const token = data?.playerToken;
    const room = rooms.get(code);

    if (!room || !validToken(token)) {
      return callback({
        success: false,
        message: "Your previous match is no longer available."
      });
    }

    let color = null;
    let oldSocketId = null;

    if (room.whiteToken === token) {
      oldSocketId = room.white;
      room.white = socket.id;
      color = "white";

      if (room.whiteCleanupTimeout) {
        clearTimeout(room.whiteCleanupTimeout);
        room.whiteCleanupTimeout = null;
      }
    } else if (room.blackToken === token) {
      oldSocketId = room.black;
      room.black = socket.id;
      color = "black";

      if (room.blackCleanupTimeout) {
        clearTimeout(room.blackCleanupTimeout);
        room.blackCleanupTimeout = null;
      }
    }

    if (!color) {
      return callback({
        success: false,
        message: "This reconnect link is not valid for this match."
      });
    }

    if (oldSocketId && oldSocketId !== socket.id) {
      const oldSocket = io.sockets.sockets.get(oldSocketId);

      if (oldSocket) {
        oldSocket.disconnect(true);
      }
    }

    socket.join(code);

    if (room.white && room.black) {
      startTimer(room);
    }

    callback({
      success: true,
      roomCode: code,
      color,
      game: getRoomState(room),
      timerSettings: room.timerSettings
    });

    socket.to(code).emit("opponentReconnected", {
      message: "Your opponent has reconnected."
    });

    io.to(code).emit("timerUpdated", getTimerState(room));

    console.log(`${color} reconnected to room ${code}.`);
  });

  // CREATE ROOM
  socket.on("createRoom", (data, callback) => {
    if (typeof callback !== "function") return;

    const timerSettings = validateTimerSettings(data?.settings);
    const playerToken = data?.playerToken;

    if (!timerSettings || !validToken(playerToken)) {
      return callback({
        success: false,
        message: "Invalid room or timer settings."
      });
    }

    const code = generateRoomCode();

    const room = {
      game: new Chess(),

      white: socket.id,
      black: null,

      whiteToken: playerToken,
      blackToken: null,

      timerSettings,

      lastMove: null,
      result: null,

      drawOffer: null,
      rematchRequester: null,

      whiteCleanupTimeout: null,
      blackCleanupTimeout: null,

      timer: {
        whiteMs: timerSettings.initialTime * 1000,
        blackMs: timerSettings.initialTime * 1000,
        incrementMs: timerSettings.increment * 1000,

        activeColor: null,
        turnStartedAt: null,
        isRunning: false,

        timedOut: false,
        winner: null
      }
    };

    rooms.set(code, room);
    socket.join(code);

    callback({
      success: true,
      roomCode: code,
      color: "white",
      game: getRoomState(room),
      timerSettings: room.timerSettings
    });

    console.log("Room created:", code);
  });

  // JOIN ROOM
  socket.on("joinRoom", (data, callback) => {
    if (typeof callback !== "function") return;

    const code = String(data?.roomCode || "").trim().toUpperCase();
    const playerToken = data?.playerToken;
    const room = rooms.get(code);

    if (!room) {
      return callback({
        success: false,
        message: "Room not found."
      });
    }

    if (
      !validToken(playerToken) ||
      room.blackToken ||
      room.white === socket.id ||
      playerToken === room.whiteToken
    ) {
      return callback({
        success: false,
        message: "This room is already full or unavailable."
      });
    }

    room.black = socket.id;
    room.blackToken = playerToken;

    socket.join(code);

    startTimer(room);

    callback({
      success: true,
      roomCode: code,
      color: "black",
      game: getRoomState(room),
      timerSettings: room.timerSettings
    });

    io.to(code).emit("playerJoined", {
      message: "Both players have joined. The game can begin."
    });

    io.to(code).emit("timerUpdated", getTimerState(room));

    console.log("Player joined room:", code);
  });

  // MAKE MOVE
  socket.on("makeMove", (data, callback) => {
    if (typeof callback !== "function") return;

    const { roomCode, from, to, promotion } = data || {};
    const code = String(roomCode || "").trim().toUpperCase();
    const room = rooms.get(code);

    if (!room) {
      return callback({
        success: false,
        message: "Room not found."
      });
    }

    const playerColor =
      room.white === socket.id ? "w" :
      room.black === socket.id ? "b" :
      null;

    if (!playerColor) {
      return callback({
        success: false,
        message: "You are not a player in this room."
      });
    }

    if (!room.black || !room.white) {
      return callback({
        success: false,
        message: "Waiting for your opponent to reconnect."
      });
    }

    if (room.result || room.timer.timedOut || room.game.isGameOver()) {
      return callback({
        success: false,
        message: "The game is already over."
      });
    }

    if (room.game.turn() !== playerColor) {
      return callback({
        success: false,
        message: "It is not your turn."
      });
    }

    const timer = room.timer;

    if (timer.isRunning && handleTimeout(code, room)) {
      return callback({
        success: false,
        message: "Your time has expired."
      });
    }

    if (
      room.timerSettings.initialTime > 0 &&
      !timer.isRunning
    ) {
      return callback({
        success: false,
        message: "The game clock is paused. Wait for both players to reconnect."
      });
    }

    if (
      timer.isRunning &&
      timer.activeColor !== (playerColor === "w" ? "white" : "black")
    ) {
      return callback({
        success: false,
        message: "Your clock is not running."
      });
    }

    try {
      const move = room.game.move({
        from,
        to,
        promotion: promotion || "q"
      });

      room.lastMove = {
        from: move.from,
        to: move.to
      };

      clearPendingOffers(room, socket.id);

      if (timer.isRunning) {
        if (playerColor === "w") {
          timer.whiteMs += timer.incrementMs;
        } else {
          timer.blackMs += timer.incrementMs;
        }
      }

      if (room.game.isGameOver()) {
        stopTimer(room);

        if (room.game.isCheckmate()) {
          const winner =
            room.game.turn() === "w" ? "black" : "white";

          room.result = {
            type: "checkmate",
            winner,
            message: `${winner === "white" ? "White" : "Black"} wins by checkmate!`
          };
        } else {
          room.result = {
            type: "draw",
            winner: null,
            message: "The game ended in a draw."
          };
        }
      } else if (timer.isRunning) {
        timer.activeColor =
          room.game.turn() === "w" ? "white" : "black";

        timer.turnStartedAt = Date.now();
      }

      const state = getRoomState(room);

      io.to(code).emit("gameUpdated", state);
      io.to(code).emit("timerUpdated", state.timer);

      if (room.result) {
        io.to(code).emit("gameEnded", room.result);
      }

      callback({
        success: true,
        game: state
      });
    } catch {
      callback({
        success: false,
        message: "Invalid move."
      });
    }
  });

  // OFFER DRAW
  socket.on("offerDraw", (code, callback) => {
    code = String(code || "").trim().toUpperCase();

    const room = rooms.get(code);

    if (!room) {
      return callback?.({
        success: false,
        message: "Room not found."
      });
    }

    if (!getPlayerColor(room, socket.id) || !room.black || !room.white) {
      return callback?.({
        success: false,
        message: "You are not in an active match."
      });
    }

    if (room.result || room.game.isGameOver() || room.timer.timedOut) {
      return callback?.({
        success: false,
        message: "The game is already over."
      });
    }

    if (room.drawOffer) {
      return callback?.({
        success: false,
        message: "A draw offer is already pending."
      });
    }

    room.drawOffer = socket.id;

    io.to(getOpponent(room, socket.id)).emit("drawOffered");

    callback?.({ success: true });
  });

  // RESPOND TO DRAW
  socket.on("respondDraw", (data, callback) => {
    const { roomCode, accepted } = data || {};
    const code = String(roomCode || "").trim().toUpperCase();

    const room = rooms.get(code);

    if (!room) {
      return callback?.({
        success: false,
        message: "Room not found."
      });
    }

    if (room.result || room.game.isGameOver() || room.timer.timedOut) {
      return callback?.({
        success: false,
        message: "The game is already over."
      });
    }

    if (
      !room.drawOffer ||
      room.drawOffer === socket.id ||
      !getPlayerColor(room, socket.id) ||
      !room.white ||
      !room.black
    ) {
      return callback?.({
        success: false,
        message: "There is no active draw offer from your opponent."
      });
    }

    const offeringPlayer = room.drawOffer;
    room.drawOffer = null;

    if (accepted === true) {
      room.result = {
        type: "agreement",
        winner: null,
        message: "The game ended by mutual agreement."
      };

      room.rematchRequester = null;

      stopTimer(room);

      io.to(code).emit("gameEnded", room.result);
      io.to(code).emit("timerUpdated", getTimerState(room));
    } else {
      io.to(offeringPlayer).emit("drawDeclined");
    }

    callback?.({ success: true });
  });

  // RESIGN
  socket.on("resign", (code, callback) => {
    code = String(code || "").trim().toUpperCase();

    const room = rooms.get(code);
    const playerColor = room
      ? getPlayerColor(room, socket.id)
      : null;

    if (!room || !playerColor) {
      return callback?.({
        success: false,
        message: "Room not found or you are not a player."
      });
    }

    if (room.result || room.game.isGameOver()) {
      return callback?.({
        success: false,
        message: "The game is already over."
      });
    }

    if (room.timer.isRunning && handleTimeout(code, room)) {
      return callback?.({
        success: false,
        message: "The game has already ended on time."
      });
    }

    const winner =
      playerColor === "white" ? "black" : "white";

    room.result = {
      type: "resignation",
      winner,
      message: `${winner === "white" ? "White" : "Black"} wins by resignation.`
    };

    room.drawOffer = null;
    room.rematchRequester = null;

    stopTimer(room);

    io.to(code).emit("gameEnded", room.result);
    io.to(code).emit("timerUpdated", getTimerState(room));

    callback?.({ success: true });
  });

  // REQUEST REMATCH
  socket.on("rematchRequest", (code, callback) => {
    code = String(code || "").trim().toUpperCase();

    const room = rooms.get(code);

    if (
      !room ||
      !getPlayerColor(room, socket.id) ||
      !room.black ||
      !room.white
    ) {
      return callback?.({
        success: false,
        message: "You are not in an active match."
      });
    }

    if (!room.result && !room.game.isGameOver()) {
      return callback?.({
        success: false,
        message: "Finish the current game before requesting a rematch."
      });
    }

    if (room.rematchRequester) {
      return callback?.({
        success: false,
        message: "A rematch request is already pending."
      });
    }

    room.rematchRequester = socket.id;

    io.to(getOpponent(room, socket.id)).emit("rematchRequest");

    callback?.({ success: true });
  });

  // RESPOND TO REMATCH
  socket.on("respondRematch", (data, callback) => {
    const { roomCode, accepted } = data || {};
    const code = String(roomCode || "").trim().toUpperCase();

    const room = rooms.get(code);

    if (!room) {
      return callback?.({
        success: false,
        message: "Room not found."
      });
    }

    if (!room.result && !room.game.isGameOver()) {
      return callback?.({
        success: false,
        message: "The current game has not finished."
      });
    }

    if (
      !room.rematchRequester ||
      room.rematchRequester === socket.id ||
      !getPlayerColor(room, socket.id) ||
      !room.white ||
      !room.black
    ) {
      return callback?.({
        success: false,
        message: "There is no active rematch request from your opponent."
      });
    }

    const requester = room.rematchRequester;

    if (accepted !== true) {
      room.rematchRequester = null;

      io.to(requester).emit("rematchDeclined");

      callback?.({ success: true });
      return;
    }

    resetRoomForRematch(room);

    io.to(code).emit("rematchStarted", getRoomState(room));
    io.to(code).emit("timerUpdated", getTimerState(room));

    callback?.({ success: true });
  });

  // LEAVE ROOM
  socket.on("leaveRoom", (code) => {
    code = String(code || "").trim().toUpperCase();

    const room = rooms.get(code);

    if (!room || !getPlayerColor(room, socket.id)) return;

    socket.leave(code);

    io.to(code).emit("opponentLeft", {
      message: "Your opponent left the match. This room has been closed."
    });

    deleteRoom(code);
  });

  // DISCONNECT AND RECONNECTION GRACE PERIOD
  socket.on("disconnect", () => {
    console.log("Player disconnected:", socket.id);

    for (const [code, room] of rooms.entries()) {
      const color = getPlayerColor(room, socket.id);

      if (!color) continue;

      // Check whether the clock expired before pausing it.
      if (room.timer.isRunning) {
        handleTimeout(code, room);
      }

      pauseTimer(room);

      // Capture the opponent ID before removing the disconnected player.
      const opponentSocketId = getOpponent(room, socket.id);

      if (room.drawOffer) {
        room.drawOffer = null;

        if (opponentSocketId) {
          io.to(opponentSocketId).emit("drawDeclined");
        }
      }

      if (room.rematchRequester) {
        room.rematchRequester = null;

        if (opponentSocketId) {
          io.to(opponentSocketId).emit("rematchDeclined");
        }
      }

      if (color === "white") {
        room.white = null;

        if (room.whiteCleanupTimeout) {
          clearTimeout(room.whiteCleanupTimeout);
        }

        room.whiteCleanupTimeout = setTimeout(() => {
          if (rooms.get(code) === room && room.white === null) {
            io.to(code).emit("opponentLeft", {
              message: "The reconnection period expired. This match has been closed."
            });

            deleteRoom(code);
          }
        }, RECONNECT_GRACE_MS);
      } else {
        room.black = null;

        if (room.blackCleanupTimeout) {
          clearTimeout(room.blackCleanupTimeout);
        }

        room.blackCleanupTimeout = setTimeout(() => {
          if (rooms.get(code) === room && room.black === null) {
            io.to(code).emit("opponentLeft", {
              message: "The reconnection period expired. This match has been closed."
            });

            deleteRoom(code);
          }
        }, RECONNECT_GRACE_MS);
      }

      io.to(code).emit("opponentDisconnected", {
        message: "Your opponent disconnected. Waiting up to 60 seconds for reconnection..."
      });

      io.to(code).emit("timerUpdated", getTimerState(room));

      console.log(`${color} disconnected from room ${code}.`);
    }
  });
});

// UPDATE TIMERS
setInterval(() => {
  for (const [code, room] of rooms.entries()) {
    if (!room.timer.isRunning) continue;

    if (handleTimeout(code, room)) continue;

    io.to(code).emit("timerUpdated", getTimerState(room));
  }
}, 250);

server.listen(PORT, () => {
  console.log(`ChessArena server running on port ${PORT}`);
});
