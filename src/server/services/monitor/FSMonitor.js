import { EventEmitter } from 'events';
import watch from 'watch';

class FSMonitor extends EventEmitter {
    root = '';

    monitor = null;

    watch(root) {
      watch.createMonitor(root, (monitor) => {
        this.unwatch();
        this.root = root;
        this.monitor = monitor;

        monitor.on('created', (f, stat) => {
          this.emit('created', f);
        });
        monitor.on('changed', (f, curr, prev) => {
          this.emit('changed', f);
        });
        monitor.on('removed', (f, stat) => {
          this.emit('removed', f);
        });
      });
    }

    unwatch() {
      if (this.monitor) {
        this.monitor.stop(); // Stop watching
        this.monitor = null;
      }
    }
}

export default FSMonitor;
