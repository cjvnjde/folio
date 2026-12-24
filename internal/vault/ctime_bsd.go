//go:build darwin || freebsd || netbsd

package vault

import "syscall"

func ctime(st *syscall.Stat_t) (seconds, nanoseconds int64) {
	return int64(st.Ctimespec.Sec), int64(st.Ctimespec.Nsec)
}
