// Loaded into the Emscripten module closure by prepare-emulator.py.
// The WebSocket is already open when synchronous POSIX connect() runs.
Module.sledInstallNetplay = (role, socket, endpoint, netplayPort, room, stream = socket) => {
  Module.sledNetplayActive = true;
  Module.sledDedicatedHost = role === 'worker';
  const animationFrame = MainLoop.requestAnimationFrame;
  let scheduled;
  let recoveryTasks;
  let recoveryTaskId = 0;
  let previousRun;
  let idlePolls = 0;
  let expedited = false;
  let lastCallbackAt = performance.now();
  // The main loop calls this first in every turn, whichever scheduler ran it.
  Module.sledResumeReplay = () => {
    if (!Module.sledNetplayActive) return false;
    // A late step still uses the pad of its own time.
    Module.sledTakePads?.();
    if (!Module.sledReplayPending) return false;
    Module._sled_netplay_resume_replay();
    if (!Module.sledReplayPending) Module.sledAfterFrame?.();
    return true;
  };
  const canWake = () => Module.sledNetplayActive && Module.sledDedicatedClient &&
    !document.hidden && !Module.sledCatchup && !Module.sledReplayPending &&
    !Module.sledPaintWideFrame && Module.sledStepDelay?.() === undefined && Module.sledCanWake?.();
  const schedule = callback => {
    scheduled?.cancel?.();
    const catchup = Module.sledCatchup;
    const hidden = document.hidden;
    const run = () => {
      if (scheduled?.run !== run) return;
      scheduled.cancel?.();
      scheduled = undefined;
      lastCallbackAt = performance.now();
      callback();
    };
    const post = () => {
      // Yield between frames without the minimum delay of nested timeouts.
      if (!recoveryTasks) {
        recoveryTasks = new MessageChannel();
        recoveryTasks.port1.onmessage = ({ data }) => {
          if (scheduled?.taskId === data) scheduled.run();
        };
      }
      const taskId = ++recoveryTaskId;
      scheduled = { callback, run, taskId };
      recoveryTasks.port2.postMessage(taskId);
    };
    // A server marker can precede the pads. Check both cursors, and return
    // to the normal scheduler after one early step even if the queue persists.
    let drain = false;
    const step = Module.sledCanWake || Module.sledStepDelay ? Module._sled_netplay_status(2) : undefined;
    if (Module.sledCanWake) {
      const behind = Module._sled_netplay_status(5);
      drain = !expedited && step === previousRun + 1 && behind >= 2 && behind <= 5 &&
        Module._sled_netplay_status(6) >= step + 2 && canWake();
    }
    const recovering = catchup || Module.sledReplayPending;
    // A guest that runs ahead of the room starts each step by the clock.
    const delay = hidden || recovering || Module.sledPaintWideFrame ? undefined : Module.sledStepDelay?.();
    idlePolls = delay <= 0 && step === previousRun ? idlePolls + 1 : 0;
    previousRun = step;
    expedited = drain;
    if (delay > 0) {
      const id = setTimeout(run, delay);
      const cancel = () => clearTimeout(id);
      scheduled = { callback, run, cancel, hurry: () => { cancel(); post(); } };
      return;
    }
    // An overdue step runs now, unless the last polls could not run it.
    const overdue = delay <= 0 && idlePolls < 2;
    if ((drain || overdue || recovering) && !hidden) {
      post();
      return;
    }
    if (hidden) {
      const id = setTimeout(run, catchup ? 0 : 1000 / 60);
      scheduled = { callback, run, cancel: () => clearTimeout(id) };
      return;
    }
    const frame = requestAnimationFrame(run);
    // A 30 Hz animation callback cannot keep up with the room's console clock.
    // Run an emulation step between paints when Chrome delays the callback.
    const timer = Module.sledDedicatedClient && !Module.sledPaintWideFrame
      ? setTimeout(run, Math.max(0, 1000 / 60 - (performance.now() - lastCallbackAt)))
      : undefined;
    scheduled = { callback, run, cancel: () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    } };
  };
  const reschedule = () => {
    if (!scheduled) return;
    schedule(scheduled.callback);
  };
  // Promote the existing callback. Only RetroArch can submit a pad or advance
  // a frame, including when a key arrives after this frame's pad was sent.
  Module.sledWakeNetplay = () => {
    const pending = scheduled;
    if (!pending || pending.taskId || pending.inputQueued || !canWake()) return;
    pending.inputQueued = true;
    queueMicrotask(() => {
      pending.inputQueued = false;
      if (scheduled === pending && canWake()) {
        expedited = true;
        pending.run();
      }
    });
  };
  MainLoop.requestAnimationFrame = schedule;
  document.addEventListener('visibilitychange', reschedule);
  socket.addEventListener('close', () => {
    Module.sledNetplayActive = false;
    delete Module.sledWakeNetplay;
    document.removeEventListener('visibilitychange', reschedule);
    MainLoop.requestAnimationFrame = animationFrame;
    if (recoveryTasks) {
      // Preserve the pending callback on the restored scheduler.
      if (scheduled?.taskId) {
        const { callback } = scheduled;
        scheduled = undefined;
        animationFrame(callback);
      }
      recoveryTasks.port1.close();
      recoveryTasks.port2.close();
    }
  }, { once: true });

  const ops = SOCKFS.websocket_sock_ops;
  const connect = ops.connect;
  const listen = ops.listen;
  const accept = ops.accept;
  let listener;
  let peerPort = 20000;
  let used = false;

  ops.accept = sock => {
    // The pinned browser SOCKFS reports EINVAL for an empty accept queue.
    // RetroArch treats errors other than EAGAIN as a failed listener.
    if (sock === listener && !sock.error && !sock.pending.length) {
      throw new FS.ErrnoError(Module.ERRNO_CODES.EAGAIN);
    }
    return accept(sock);
  };

  function attach(sock, ws, port) {
    ws.binaryType = 'arraybuffer';
    ws._socket = { remoteAddress: '127.0.0.1', remotePort: port };
    const peer = ops.createPeer(sock, ws);
    sock.daddr = peer.addr;
    sock.dport = peer.port;
  }

  // The room reads its sockets once a step. Remember when each message came,
  // so that a guest learns how much time its pad really had.
  function recordArrivals(sock, ws) {
    const arrivals = [];
    let received = 0;
    sock.sledRead = 0;
    ws.addEventListener('message', ({ data }) => {
      received += data.byteLength;
      arrivals.push({ end: received, at: performance.now() });
      if (arrivals.length > 200) arrivals.shift();
    });
    sock.sledArrival = unread => {
      const end = sock.sledRead - unread;
      while (arrivals[0]?.end < end) arrivals.shift();
      return arrivals[0]?.at;
    };
  }
  if (role === 'worker') {
    // Count what RetroArch has read. Adding up the queue for each pad would
    // let a flood of pads stop the room.
    const { recvmsg } = ops;
    ops.recvmsg = (sock, length, flags) => {
      const message = recvmsg(sock, length, flags);
      const peek = flags & 2;
      if (message && !peek && sock.sledArrival) sock.sledRead += message.buffer.length;
      return message;
    };
    Module.sledPadAge = (fd, unread) => {
      const now = performance.now();
      return now - (SOCKFS.getSocket(fd)?.sledArrival?.(unread) ?? now);
    };
  }

  ops.connect = (sock, addr, port) => {
    if (used || role !== 'guest' || sock.type !== 1 || addr !== '127.0.0.1' || port !== netplayPort) {
      return connect(sock, addr, port);
    }
    used = true;
    attach(sock, stream, port);
    const receive = stream.onmessage;
    stream.onmessage = event => {
      receive(event);
      // Use the wait for the next step to correct the past ones.
      scheduled?.hurry?.();
    };
  };

  ops.listen = (sock, backlog) => {
    if (used || role === 'guest' || sock.type !== 1 || sock.sport !== netplayPort) {
      return listen(sock, backlog);
    }
    used = true;
    listener = sock;
    const pending = new Set();
    sock.server = {
      close() {
        socket.close();
        for (const ws of pending) ws.close();
        for (const child of sock.pending.splice(0)) FS.close(child.stream);
      },
    };
    socket.addEventListener('message', event => {
      if (typeof event.data !== 'string' || !/^[a-f0-9]{48}$/.test(event.data)) return;
      if (pending.size + sock.pending.length >= (role === 'worker' ? 4 : 3)) return;
      const ws = new WebSocket(endpoint);
      pending.add(ws);
      ws.addEventListener('close', () => pending.delete(ws), { once: true });
      ws.addEventListener('open', () => {
        pending.delete(ws);
        if (!sock.server) { ws.close(); return; }
        ws.send(JSON.stringify({ role: 'accept', room, ticket: event.data }));
        const child = SOCKFS.createSocket(sock.family, sock.type, sock.protocol);
        attach(child, ws, peerPort);
        if (role === 'worker') recordArrivals(child, ws);
        peerPort = peerPort === 65535 ? 20000 : peerPort + 1;
        sock.pending.push(child);
        SOCKFS.emit('connection', sock.stream.fd);
      }, { once: true });
    });
    if (role === 'worker') socket.send('listening');
  };
};
