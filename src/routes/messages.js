import { Router } from 'express';
import { Message, Room } from '../models/index.js';
import { requireAuth, wrap } from '../middleware/auth.js';
const r = Router(); r.use(requireAuth);
// A "room moderator" = the moderator assigned to THAT room, or an admin. Other moderators and ordinary members are refused, here on the server.
const canModerate = async (roomId, user) => user.role === 'ADMIN' || !!(await Room.exists({ _id: roomId, assignedModerator: user._id }));
const setPin = (want) => wrap(async (req, res) => {
  const m = await Message.findById(req.params.id); if (!m || m.deletedAt) return res.status(404).json({ error: 'Not found' });
  if (!(await canModerate(m.room, req.user))) return res.status(403).json({ error: 'Only room moderators can pin or unpin messages' });
  if (m.messageType === 'SYSTEM') return res.status(400).json({ error: 'System messages cannot be pinned' });
  const pinned = want ?? (typeof req.body?.pinned === 'boolean' ? req.body.pinned : !m.pinned); // POST /pin keeps its old toggle behaviour
  m.pinned = pinned; m.pinnedBy = pinned ? req.user._id : undefined; m.pinnedAt = pinned ? new Date() : undefined; await m.save();
  req.app.get('io')?.to(`room:${m.room}`).emit('message:pinned', { id: m._id, pinned }); res.json({ pinned });
});
r.post('/:id/pin', setPin()); r.post('/:id/unpin', setPin(false));
// Every pinned message of a room (older ones may not be in the loaded page of chat history).
r.get('/room/:roomId/pinned', wrap(async (req, res) => {
  const ok = await Room.exists({ _id: req.params.roomId, $or: [{ participants: req.user._id }, { assignedModerator: req.user._id }, ...(req.user.role === 'ADMIN' ? [{}] : [])] }); if (!ok) return res.status(403).json({ error: 'Not a member' });
  res.json(await Message.find({ room: req.params.roomId, pinned: true, deletedAt: null }).sort({ pinnedAt: -1, createdAt: -1 }).limit(20).populate('sender', 'fullName profileImage role').lean());
}));
r.delete('/:id', wrap(async (req, res) => {
  const m = await Message.findById(req.params.id); if (!m) return res.status(404).json({ error: 'Not found' });
  if (!(m.sender?.equals(req.user._id) || (await canModerate(m.room, req.user)))) return res.status(403).json({ error: 'Forbidden' });
  m.deletedAt = new Date(); await m.save(); req.app.get('io')?.to(`room:${m.room}`).emit('message:deleted', { id: m._id }); res.json({ deleted: true });
}));
r.post('/room/:roomId/announce', wrap(async (req, res) => { // moderators can always post updates, even when member chat is closed
  if (!(await canModerate(req.params.roomId, req.user))) return res.status(403).json({ error: 'Forbidden' });
  const m = await Message.create({ room: req.params.roomId, sender: req.user._id, content: String(req.body.content).slice(0, 2000), messageType: 'ANNOUNCEMENT', pinned: !!req.body.pin, ...(req.body.pin && { pinnedBy: req.user._id, pinnedAt: new Date() }) });
  req.app.get('io')?.to(`room:${req.params.roomId}`).emit('message:new', m); res.status(201).json(m);
}));
export default r;
