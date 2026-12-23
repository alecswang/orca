#include <stdio.h>
#include <stdlib.h>
#include <sys/types.h>
#include <errno.h>
#include <string.h>
int csops(pid_t,unsigned,void*,size_t); pid_t responsibility_get_pid_responsible_for_pid(pid_t);
int main(int c,char**v){pid_t p=atoi(v[1]);char b[1024];for(int o=11;o<=14;o+=3){memset(b,0,1024);int r=csops(p,o,b,1024);printf("op%d r=%d e=%d '%s' ",o,r,r?errno:0,r?"":b+8);}printf("responsible=%d\n",responsibility_get_pid_responsible_for_pid(p));}
