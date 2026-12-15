package app

import "g-sign/internal/provider"

func (a *App) reader() provider.Reader {
	if a.Reader != nil {
		return a.Reader
	}
	return a.Garmin
}
