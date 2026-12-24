package vault

import "syscall"

func ctime(st *syscall.Stat_t) (seconds, nanoseconds int64) {
	return int64(st.Ctim.Sec), int64(st.Ctim.Nsec)
}
