package cron

func (h *Handler) building(id string) bool {
	h.build.mu.Lock()
	defer h.build.mu.Unlock()
	return h.build.running[id]
}
