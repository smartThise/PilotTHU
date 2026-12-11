// Run the packaged mobile Node library in a child process. The host owns its
// stdin pipe, so the shared backend can shut down when Android ends the app.
namespace node {
int Start(int argc, char** argv);
}

int main(int argc, char** argv) {
    return node::Start(argc, argv);
}
