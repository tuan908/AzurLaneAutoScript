//go:build windows && portable

package main

import (
	"embed"
	"io/fs"
)

//go:embed dashboard-dist
var dashboardAssets embed.FS

func init() {
	var err error
	embeddedDashboard, err = fs.Sub(dashboardAssets, "dashboard-dist")
	if err != nil {
		panic(err)
	}
}
